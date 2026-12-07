// Relais IA V4 — branchement réel des paiements Stars (base Supabase + Telegram).
// Utilisé par telegram-webhook. La logique de décision est dans stars.ts (testée avec des simulations).
import { db, starsPreviewLookup, tg } from "./core.ts";
import { type ManualInput, type ManualResult, orderMedia, sendManualOffer } from "./stars_manual.ts";
import { base64ToBytes, previewIdsError, previewRejection } from "./stars_preview.ts";
import { handlePaymentUpdate, manualTestSendRefusal, matchStarTransactions, presentStarsOffer, previewKey, type StarOffer, type PaymentDeps, type PaymentOutcome, paymentDiagnostic, type ReconOrder, type StarTx } from "./stars.ts";

const BUCKET = "relais-preview-media";

async function track(user_id: string, chat_id: number | null, kind: string, detail: Record<string, unknown>) {
  const { error } = await db.from("funnel_events").insert({ user_id, chat_id, kind, detail });
  if (error) console.error("funnel_events", kind, error.message);
}

async function ownerChat(user_id: string): Promise<number | null> {
  const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("user_id", user_id).maybeSingle();
  if (!link?.telegram_user_id) return null;
  const { data: bc } = await db.from("business_connections").select("user_chat_id").eq("telegram_user_id", link.telegram_user_id).eq("is_enabled", true).maybeSingle();
  return bc?.user_chat_id ?? null;
}

export function paymentDeps(): PaymentDeps {
  return {
    async findOrder(payload) {
      if (!payload) return null;
      const { data: o } = await db.from("star_orders")
        .select("id,user_id,chat_id,offer_id,payload,delivery,star_count,status,telegram_payment_charge_id,payer_tg_id,source,media_ids,star_offers(active,star_offer_media(position,media_items(id,storage_path,kind))),chats(tg_chat_id)")
        .eq("payload", payload).maybeSingle();
      if (!o) return null;
      // Vente manuelle : on livre la copie figée de ce qui a été vendu (photos du propriétaire uniquement).
      const snapIds: number[] = Array.isArray((o as any).media_ids) ? (o as any).media_ids.map(Number) : [];
      const { data: snap } = snapIds.length
        ? await db.from("media_items").select("id,storage_path,kind,active").eq("user_id", (o as any).user_id).eq("tier", "paid").in("id", snapIds)
        : { data: [] as any[] };
      const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("user_id", o.user_id).maybeSingle();
      const { data: bc } = link?.telegram_user_id
        ? await db.from("business_connections").select("id").eq("telegram_user_id", link.telegram_user_id).eq("is_enabled", true).maybeSingle()
        : { data: null };
      const offer: any = (o as any).star_offers;
      const packMedia = (offer?.star_offer_media ?? []).sort((x: any, y: any) => x.position - y.position)
        .map((x: any) => ({ id: x.media_items.id, ref: x.media_items.storage_path, kind: x.media_items.kind }));
      const media = orderMedia(snapIds, (snap ?? []).map((m: any) => ({ id: Number(m.id), ref: m.storage_path, kind: m.kind, active: !!m.active })), packMedia);
      return {
        ...(o as any),
        // Vente manuelle : vendable tant que toutes les photos vendues existent encore (le pack peut avoir changé depuis).
        offer_active: snapIds.length ? media !== null : !!offer?.active,
        media: (media ?? []).map((m: any) => ({ id: m.id, ref: m.ref, kind: m.kind })),
        tg_chat_id: (o as any).chats?.tg_chat_id,
        connection_id: bc?.id ?? null,
      };
    },
    async recordEvent(e) {
      const { error } = await db.from("star_payment_events").insert({
        user_id: e.user_id, order_id: e.order_id, update_id: e.update_id, kind: e.kind,
        telegram_payment_charge_id: e.charge_id, star_count: e.star_count, detail: e.detail ?? {},
      });
      if (error?.code === "23505") return false; // déjà enregistré : doublon
      if (error) throw new Error("Journal de paiement : " + error.message);
      return true;
    },
    async markPaid(id, charge, payer) {
      // Passage unique vers « paid ». « cancelled » est accepté : un média payant déjà affiché peut être acheté après un refus.
      const { data } = await db.from("star_orders").update({ status: "paid", paid_at: new Date().toISOString(), telegram_payment_charge_id: charge, payer_tg_id: payer })
        .eq("id", id).in("status", ["offered", "cancelled"]).select("id");
      return (data ?? []).length === 1;
    },
    async markDelivered(id) { await db.from("star_orders").update({ status: "delivered", delivered_at: new Date().toISOString(), error: null }).eq("id", id); },
    async markDeliveryFailed(id, err) { await db.from("star_orders").update({ status: "delivery_failed", error: err.slice(0, 300) }).eq("id", id); },
    async markRefunded(id) { await db.from("star_orders").update({ status: "refunded", refunded_at: new Date().toISOString() }).eq("id", id); },
    async deliver(o) {
      if (!o.connection_id) throw new Error("Connexion Business indisponible");
      if (!o.media.length) throw new Error("Aucun média associé à l'offre");
      let sentNow = 0;
      for (const m of o.media) {
        // Chaque média d'une commande n'est envoyé qu'une fois (identifiant d'opération unique).
        const op = `star:${o.id}:${m.id}`;
        const { error: rerr } = await db.from("conversation_actions").insert({ user_id: (o as any).user_id, chat_id: o.chat_id, operation_id: op, action: "DELIVER_STARS_ORDER", status: "reserved", media_ref: m.ref });
        if (rerr?.code === "23505") {
          // Déjà réservé : livré → on passe ; échec certain (Telegram a refusé) → on reprend la réservation ;
          // réservé sans issue connue → envoi incertain : jamais renvoyé automatiquement (pas de double livraison).
          const { data: prev } = await db.from("conversation_actions").select("status").eq("operation_id", op).maybeSingle();
          if (prev?.status === "executed") continue;
          if (prev?.status !== "failed") throw new Error(`Envoi incertain d'une photo (${op}) : à vérifier dans la conversation avant tout renvoi`);
          const { data: retook } = await db.from("conversation_actions").update({ status: "reserved", error: null, updated_at: new Date().toISOString() })
            .eq("operation_id", op).eq("status", "failed").select("id");
          if ((retook ?? []).length !== 1) throw new Error(`Photo ${op} déjà en cours d'envoi`);
        } else if (rerr) throw new Error(rerr.message);
        if (sentNow++) await new Promise((r) => setTimeout(r, 1100)); // rythme Telegram : une photo par seconde dans une discussion
        let res: any;
        try {
          const { data: signed } = await db.storage.from(BUCKET).createSignedUrl(m.ref, 300);
          if (!signed?.signedUrl) throw new Error("Média indisponible dans le stockage");
          res = await tg(m.kind === "video" ? "sendVideo" : "sendPhoto", { business_connection_id: o.connection_id, chat_id: o.tg_chat_id, [m.kind === "video" ? "video" : "photo"]: signed.signedUrl, protect_content: true });
        } catch (e) {
          // Refus certain (erreur avant ou de Telegram) : la photo pourra être reprise par la vérification des paiements.
          await db.from("conversation_actions").update({ status: "failed", error: String((e as Error).message ?? e).slice(0, 500), updated_at: new Date().toISOString() }).eq("operation_id", op);
          throw e;
        }
        await db.from("conversation_actions").update({ status: "executed", telegram_message_id: res.message_id, updated_at: new Date().toISOString() }).eq("operation_id", op);
        await db.from("media_send_history").insert({ user_id: (o as any).user_id, contact_id: o.chat_id, media_id: m.id, media_ref: m.ref, kind: "paid_media", delivery_status: "sent", telegram_message_id: res.message_id, operation_id: op });
        await db.from("messages").insert({ user_id: (o as any).user_id, chat_id: o.chat_id, tg_message_id: res.message_id, role: "ai", text: "[Média payant livré après paiement Stars]" });
      }
      await track((o as any).user_id, o.chat_id, "stars_delivered", { order_id: o.id });
    },
    async answerPreCheckout(id, ok, error) {
      await tg("answerPreCheckoutQuery", { pre_checkout_query_id: id, ok, ...(ok ? {} : { error_message: error ?? "Paiement impossible" }) });
    },
    async onPaid(o) {
      const now = new Date().toISOString();
      const { data: chat } = await db.from("chats").select("contact_status,title").eq("id", o.chat_id).maybeSingle();
      if (chat && chat.contact_status !== "DO_NOT_CONTACT" && chat.contact_status !== "CUSTOMER") {
        await db.from("chats").update({ contact_status: "CUSTOMER", status_updated_at: now }).eq("id", o.chat_id);
        await db.from("contact_status_events").insert({ user_id: o.user_id, chat_id: o.chat_id, from_status: chat.contact_status, to_status: "CUSTOMER", reason: `Achat Stars confirmé par Telegram (${o.star_count} ⭐)`, source: "payment" });
      }
      await track(o.user_id, o.chat_id, "stars_paid", { order_id: o.id, star_count: o.star_count });
      const oc = await ownerChat(o.user_id);
      if (oc) await tg("sendMessage", { chat_id: oc, text: `⭐ Achat confirmé par Telegram : ${chat?.title ?? "un contact"} a payé ${o.star_count} Stars.` }).catch(() => {});
    },
    async onDeliveryFailed(o, err) {
      await track(o.user_id, o.chat_id, "stars_delivery_failed", { order_id: o.id, error: err.slice(0, 200) });
      const oc = await ownerChat(o.user_id);
      // Message au propriétaire uniquement (sa propre discussion avec le bot), jamais au contact.
      if (oc) await tg("sendMessage", { chat_id: oc, text: `⚠️ Paiement Stars confirmé (${o.star_count} ⭐) mais livraison incomplète : ${err.slice(0, 160)}\nUne nouvelle tentative automatique a lieu pendant 24 h ; vérifie la discussion (Conversations → Commandes Stars) ou rembourse si besoin.` }).catch(() => {});
    },
  };
}

/** Point d'entrée du webhook pour les mises à jour de paiement. Retourne null si la mise à jour n'est pas un paiement. */
export async function handleStarsUpdate(u: any): Promise<PaymentOutcome | null> {
  const m = u.message ?? u.business_message;
  if (!u.pre_checkout_query && !u.purchased_paid_media && !m?.successful_payment && !m?.refunded_payment) return null;
  return await handlePaymentUpdate(u, paymentDeps());
}

// ---------- Diagnostic : ce que Telegram envoie réellement autour d'un paiement en Business ----------
// La documentation ne précise pas quelles mises à jour arrivent pour un achat dans une discussion Business.
// On enregistre uniquement la STRUCTURE (noms de champs), jamais le contenu des messages.
export async function logPaymentDiagnostics(u: any): Promise<void> {
  try {
    const d = paymentDiagnostic(u);
    if (!d) return;
    await db.from("star_payment_events").insert({ kind: "diagnostic", update_id: typeof u.update_id === "number" ? u.update_id : null, detail: d });
  } catch (e) { console.error("diagnostic", (e as Error).message); }
}

// ---------- Réconciliation avec l'historique officiel des Stars du bot ----------
// getStarTransactions liste les paiements reçus par le BOT (source officielle Telegram). Si un achat y figure avec
// notre payload, il est confirmé même si la mise à jour du webhook n'est jamais arrivée.
// getBusinessAccountStarBalance (droit « voir les cadeaux et Stars ») donne seulement le solde du compte Business.
export async function reconcileStars(user_id: string) {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const { data: orders } = await db.from("star_orders").select("id,payload,status,delivery,star_count").eq("user_id", user_id).gte("created_at", since);
  const tx: StarTx[] = [];
  for (let offset = 0; offset < 500; offset += 100) {
    const r = await tg("getStarTransactions", { offset, limit: 100 });
    tx.push(...(r?.transactions ?? []));
    if ((r?.transactions ?? []).length < 100) break;
  }
  const d = paymentDeps();
  const matched = [];
  for (const m of matchStarTransactions(tx, (orders ?? []) as ReconOrder[])) {
    let newly = false;
    if (m.confirm) {
      const fresh = await d.recordEvent({ kind: "reconciled", order_id: m.order.id, charge_id: `tx:${m.tx.id}`, star_count: m.tx.amount, update_id: null, user_id, detail: { transaction_type: m.tx.source?.transaction_type, date: m.tx.date } });
      if (fresh && (await d.markPaid(m.order.id, m.charge, m.payer))) {
        newly = true;
        const full = await d.findOrder(m.order.payload);
        if (full) {
          await d.onPaid(full);
          if (m.order.delivery === "invoice_link") {
            try { await d.deliver(full); await d.markDelivered(m.order.id); } catch (e) { await d.markDeliveryFailed(m.order.id, String((e as Error).message)); }
          } else await d.markDelivered(m.order.id); // média payant : déjà débloqué par Telegram
        }
      }
    }
    matched.push({ order_id: m.order.id, status_before: m.order.status, transaction_type: m.tx.source?.transaction_type, amount: m.tx.amount, date: m.tx.date, newly_confirmed: newly, problem: m.problem });
  }
  const redelivered = await completePaidDeliveries(user_id);
  const botBalance = await tg("getMyStarBalance", {}).then((r: any) => r?.amount ?? null).catch(() => null);
  let businessBalance: number | string | null = null;
  const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("user_id", user_id).maybeSingle();
  const { data: bc } = link?.telegram_user_id ? await db.from("business_connections").select("id").eq("telegram_user_id", link.telegram_user_id).eq("is_enabled", true).maybeSingle() : { data: null };
  if (bc?.id) businessBalance = await tg("getBusinessAccountStarBalance", { business_connection_id: bc.id }).then((r: any) => r?.amount ?? null)
    .catch((e: Error) => `indisponible (${String(e.message).slice(0, 120)})`);
  const { data: recent } = await db.from("star_payment_events").select("kind,detail,created_at").eq("user_id", user_id)
    .gte("created_at", since).order("created_at", { ascending: false }).limit(20);
  const { data: diag } = await db.from("star_payment_events").select("kind,detail,created_at").eq("kind", "diagnostic")
    .gte("created_at", since).order("created_at", { ascending: false }).limit(10);
  return { bot_transactions_seen: tx.length, matched, redelivered, bot_balance: botBalance, business_balance: businessBalance, recent_events: recent ?? [], diagnostics: diag ?? [] };
}

/**
 * Termine la livraison des commandes PAYÉES (preuve Telegram déjà enregistrée) restées incomplètes :
 * webhook interrompu, erreur d'envoi. Chaque photo n'est envoyée qu'une fois (identifiant d'opération unique),
 * donc relancer ne renvoie jamais une photo déjà partie. Aucune commande non payée n'est touchée.
 */
export async function completePaidDeliveries(user_id: string | null, minAgeMs = 60_000, maxAgeMs: number | null = null, limit = 20): Promise<{ order_id: string; ok: boolean; error?: string }[]> {
  const before = new Date(Date.now() - minAgeMs).toISOString();
  let qy = db.from("star_orders").select("id,payload").in("status", ["paid", "delivery_failed"]).eq("delivery", "invoice_link")
    .not("telegram_payment_charge_id", "is", null).lte("paid_at", before)
    // Envoi incertain : vérification humaine, jamais de nouvelle tentative automatique.
    .or("error.is.null,error.not.like.Envoi incertain*").order("paid_at").limit(limit);
  if (user_id) qy = qy.eq("user_id", user_id);
  if (maxAgeMs !== null) qy = qy.gte("paid_at", new Date(Date.now() - maxAgeMs).toISOString());
  const { data: orders } = await qy;
  const d = paymentDeps();
  const out: { order_id: string; ok: boolean; error?: string }[] = [];
  for (const o of orders ?? []) {
    const full = await d.findOrder(o.payload);
    if (!full) continue;
    try { await d.deliver(full); await d.markDelivered(o.id); out.push({ order_id: o.id, ok: true }); }
    catch (e) { const msg = String((e as Error).message ?? e); await d.markDeliveryFailed(o.id, msg); out.push({ order_id: o.id, ok: false, error: msg.slice(0, 200) }); }
  }
  return out;
}

// ---------- Envoi manuel d'une offre Stars au compte de test autorisé ----------
// Utilisé par l'action api « stars_send_test_offer ». Ne passe jamais par le worker ni par les offres automatiques.
export async function sendTestOffer(user_id: string, isAdmin: boolean, chatId: number, offerId: number) {
  const [{ data: settings }, { data: chat }, { data: o }, { data: link }] = await Promise.all([
    db.from("bot_settings").select("stars_test_tg_user_id,stars_terms_text").eq("user_id", user_id).maybeSingle(),
    db.from("chats").select("id,tg_chat_id,title,do_not_contact").eq("id", chatId).eq("user_id", user_id).maybeSingle(),
    db.from("star_offers").select("id,title,description,star_count,delivery,active,adult_only,required_media,star_offer_media(position,media_items(id,storage_path,kind,active))")
      .eq("id", offerId).eq("user_id", user_id).maybeSingle(),
    db.from("telegram_links").select("telegram_user_id").eq("user_id", user_id).maybeSingle(),
  ]);
  const { data: bc } = link?.telegram_user_id
    ? await db.from("business_connections").select("id").eq("telegram_user_id", link.telegram_user_id).eq("is_enabled", true).maybeSingle()
    : { data: null };
  const offer: StarOffer | null = o ? {
    id: o.id, title: o.title, description: o.description, star_count: o.star_count, delivery: o.delivery, active: o.active, adult_only: o.adult_only,
    required_media: o.required_media ?? undefined,
    media: ((o as any).star_offer_media ?? []).filter((x: any) => x.media_items?.active).sort((x: any, y: any) => x.position - y.position)
      .map((x: any) => ({ id: x.media_items.id, ref: x.media_items.storage_path, kind: x.media_items.kind })),
  } : null;
  const refusal = manualTestSendRefusal({ isAdmin, allowedTgId: settings?.stars_test_tg_user_id ?? null, chat: chat as any, offer, hasConnection: !!bc?.id });
  if (refusal) return { ok: false as const, status: isAdmin ? 400 : 403, error: refusal };

  let orderId: string | null = null;
  const r = await presentStarsOffer({
    connectionId: bc!.id, tgChatId: chat!.tg_chat_id, tg, previewUrl: starsPreviewLookup(user_id),
    async mediaUrl(ref) {
      const { data, error } = await db.storage.from(BUCKET).createSignedUrl(ref, 300);
      if (error || !data?.signedUrl) throw new Error("Média indisponible dans le stockage");
      return data.signedUrl;
    },
    async openOrder(of, payload) {
      // Index unique « une commande ouverte par contact et par offre » : empêche les doubles envois, même simultanés.
      const { data, error } = await db.from("star_orders").insert({ user_id, chat_id: chat!.id, offer_id: of.id, payload, delivery: of.delivery, star_count: of.star_count })
        .select("id,chat_id,offer_id,payload,delivery,star_count,status").single();
      if (error?.code === "23505") return "already_open";
      if (error || !data) throw new Error("Commande impossible : " + (error?.message ?? ""));
      orderId = data.id;
      return data as any;
    },
    async setOrderMessage(id, mid, invoiceLink) {
      await db.from("star_orders").update({ tg_message_id: mid, invoice_link: invoiceLink }).eq("id", id);
      await db.from("messages").insert({ user_id, chat_id: chat!.id, tg_message_id: mid, role: "ai", text: `[Offre Stars envoyée manuellement — test] ${offer!.title} — ${offer!.star_count} ⭐` });
    },
    async cancelOrder(id, err) { await db.from("star_orders").update({ status: "cancelled", error: err.slice(0, 300) }).eq("id", id).eq("status", "offered"); },
  }, offer!, settings?.stars_terms_text ? String(settings.stars_terms_text).slice(0, 200) : null);

  if (!r.ok) {
    if (r.alreadyOpen) {
      const { data: open } = await db.from("star_orders").select("id,tg_message_id,created_at").eq("chat_id", chat!.id).eq("offer_id", offer!.id).eq("status", "offered").maybeSingle();
      return { ok: false as const, status: 409, error: "Cette offre a déjà été envoyée à ce compte et attend son paiement : aucun second envoi.", order_id: open?.id ?? null, telegram_message_id: open?.tg_message_id ?? null };
    }
    return { ok: false as const, status: 502, error: "Envoi Telegram échoué : " + r.reason };
  }
  await track(user_id, chat!.id, "stars_offer_presented", { order_id: r.orderId, offer_id: offer!.id, manual_test: true });
  return { ok: true as const, order_id: r.orderId, telegram_message_id: r.messageId, method: offer!.delivery === "paid_media" ? "sendPaidMedia" : r.withPreview ? "createInvoiceLink + sendPhoto (aperçu flouté)" : "createInvoiceLink + sendMessage",
    caption: r.text, star_count: offer!.star_count, chat_title: chat!.title, sent_at: new Date().toISOString() };
}

// ---------- Offre Stars MANUELLE (tableau de bord → une discussion) ----------
// Utilisé par l'action api « stars_manual_offer ». Même commande, même paiement, même livraison que la vente automatique.
// Aucun appel IA. Le propriétaire reprend la main : l'IA marque une pause dans cette discussion, comme après un message manuel.
export async function sendManualStarsOffer(user_id: string, chatId: number, i: ManualInput): Promise<ManualResult> {
  const [{ data: settings }, { data: chat }, { data: link }] = await Promise.all([
    db.from("bot_settings").select("stars_enabled,stars_test_tg_user_id,stars_terms_text,resume_minutes").eq("user_id", user_id).maybeSingle(),
    db.from("chats").select("id,tg_chat_id,title,do_not_contact,commercial_optout,contact_status,ai_suspended,ai_suspended_source,ai_stopped").eq("id", chatId).eq("user_id", user_id).maybeSingle(),
    db.from("telegram_links").select("telegram_user_id").eq("user_id", user_id).maybeSingle(),
  ]);
  const { data: bc } = link?.telegram_user_id
    ? await db.from("business_connections").select("id,can_reply").eq("telegram_user_id", link.telegram_user_id).eq("is_enabled", true).maybeSingle()
    : { data: null };
  return await sendManualOffer({
    async loadContext(inp) {
      const [{ data: o }, { data: media }, { data: last }, { data: declines }] = await Promise.all([
        inp.offerId !== null
          ? db.from("star_offers").select("id,title,description,star_count,delivery,active,adult_only,required_media,archived,star_offer_media(position,media_items(id,storage_path,kind,active,tier))")
            .eq("id", inp.offerId).eq("user_id", user_id).maybeSingle()
          : Promise.resolve({ data: null }),
        inp.mediaIds.length
          ? db.from("media_items").select("id,storage_path,kind,tier,active").eq("user_id", user_id).in("id", inp.mediaIds)
          : Promise.resolve({ data: [] as any[] }),
        chat ? db.from("messages").select("created_at").eq("chat_id", chat.id).eq("role", "contact").order("created_at", { ascending: false }).limit(1).maybeSingle() : Promise.resolve({ data: null }),
        chat ? db.from("offer_declines").select("offer_id").eq("chat_id", chat.id).not("offer_id", "is", null) : Promise.resolve({ data: [] as any[] }),
      ]);
      const offer: StarOffer | null = o && !(o as any).archived ? {
        id: o.id, title: o.title, description: o.description, star_count: o.star_count, delivery: o.delivery, active: o.active, adult_only: o.adult_only,
        required_media: o.required_media ?? undefined,
        // Un pack ne vend que des photos payantes et actives.
        media: ((o as any).star_offer_media ?? []).filter((x: any) => x.media_items?.active && x.media_items?.tier === "paid").sort((x: any, y: any) => x.position - y.position)
          .map((x: any) => ({ id: x.media_items.id, ref: x.media_items.storage_path, kind: x.media_items.kind })),
      } : null;
      return {
        starsEnabled: !!settings?.stars_enabled, testTgId: settings?.stars_test_tg_user_id ?? null,
        chat: chat as any, connection: bc?.id ? { id: bc.id, canReply: bc.can_reply !== false } : null,
        offer, media: (media ?? []).map((m: any) => ({ id: Number(m.id), ref: m.storage_path, kind: m.kind, tier: m.tier, active: !!m.active })),
        lastContactAt: (last as any)?.created_at ?? null,
        declinedOfferIds: (declines ?? []).map((x: any) => Number(x.offer_id)),
        termsLine: settings?.stars_terms_text ? String(settings.stars_terms_text).slice(0, 200) : null,
        now: Date.now(),
      };
    },
    async findByRequest(requestId) {
      const { data } = await db.from("star_orders").select("id,status,tg_message_id,star_count").eq("user_id", user_id).eq("request_id", requestId).maybeSingle();
      return data ? { id: data.id, status: data.status, tg_message_id: data.tg_message_id ?? null, star_count: data.star_count } : null;
    },
    present: {
      tg, previewUrl: starsPreviewLookup(user_id),
      async mediaUrl() { throw new Error("Aucun média envoyé avant paiement"); }, // lien de facture : rien n'est montré avant paiement
      async openOrder(of, payload, f) {
        const { data, error } = await db.from("star_orders").insert({
          user_id, chat_id: chat!.id, offer_id: of.id || null, payload, delivery: "invoice_link", star_count: f.star_count,
          source: f.source, title: f.title, description: f.description, media_ids: f.media_ids, request_id: f.request_id,
        }).select("id,chat_id,offer_id,payload,delivery,star_count,status").single();
        if (error?.code === "23505") return "already_open";
        if (error || !data) throw new Error("Commande impossible : " + (error?.message ?? ""));
        return data as any;
      },
      async setOrderMessage(id, mid, invoiceLink) {
        await db.from("star_orders").update({ tg_message_id: mid, invoice_link: invoiceLink }).eq("id", id);
      },
      async cancelOrder(id, err) {
        // Rien n'est parti : la demande est libérée (request_id retiré) pour qu'un nouvel essai reste possible.
        await db.from("star_orders").update({ status: "cancelled", error: err.slice(0, 300), request_id: null }).eq("id", id).eq("status", "offered");
      },
    },
    async afterSent(r) {
      const now = new Date();
      const resume = Number(settings?.resume_minutes ?? 30);
      const text = `[Offre Stars envoyée manuellement] ${r.offer.title} — ${r.offer.star_count} ⭐ (${r.offer.media.length} photo${r.offer.media.length > 1 ? "s" : ""})`;
      // Message du PROPRIÉTAIRE : le worker annule toute réponse IA en cours et l'IA marque une pause (comme une réponse manuelle).
      await db.from("messages").insert({ user_id, chat_id: r.chat.id, tg_message_id: r.messageId, role: "owner", text });
      await db.from("chats").update({ last_message_at: now.toISOString(), last_message_preview: text.slice(0, 120), unread: 0, paused_until: new Date(now.getTime() + resume * 60_000).toISOString() }).eq("id", r.chat.id);
      await db.from("replies").update({ status: "cancelled", error: "Offre Stars envoyée manuellement" }).eq("chat_id", r.chat.id).in("status", ["scheduled", "generating", "draft"]);
      await db.from("events").insert({ user_id, chat_id: r.chat.id, kind: "owner" });
      // Mêmes statistiques que les offres automatiques, avec l'origine en plus.
      await track(user_id, r.chat.id, "stars_offer_presented", { order_id: r.orderId, offer_id: r.offer.id || null, star_count: r.offer.star_count, source: "manual" });
      await track(user_id, r.chat.id, "stars_manual_offer", { order_id: r.orderId, offer_id: r.offer.id || null, star_count: r.offer.star_count, media_count: r.offer.media.length });
      // Une suspension (« À examiner », « Pas payé ») n'est jamais levée par un envoi manuel.
    },
  }, i);
}

// ---------- Aperçu flouté (préparé dans le tableau de bord) ----------
/** Photos du propriétaire, payantes et actives : seules celles-ci ont un aperçu de vente. */
async function sellableIds(user_id: string, ids: number[]): Promise<boolean> {
  const { data } = await db.from("media_items").select("id").eq("user_id", user_id).eq("tier", "paid").eq("active", true).in("id", ids);
  return (data ?? []).length === ids.length;
}

/** Aperçu déjà prêt pour ces photos ? URL courte (10 min) pour l'afficher au propriétaire. */
export async function starsPreviewStatus(user_id: string, ids: number[]) {
  const bad = previewIdsError(ids);
  if (bad) return { ok: false as const, status: 400, error: bad };
  if (!(await sellableIds(user_id, ids))) return { ok: false as const, status: 404, error: "Photo introuvable, gratuite ou désactivée" };
  const { data, error } = await db.storage.from(BUCKET).createSignedUrl(previewKey(user_id, ids), 600);
  return { ok: true as const, exists: !error && !!data?.signedUrl, url: !error ? data?.signedUrl ?? null : null };
}

/** Enregistre l'aperçu flouté fabriqué par le navigateur, après contrôle (JPEG, petite taille, peu de détail). */
export async function saveStarsPreview(user_id: string, ids: number[], base64: string) {
  const bad = previewIdsError(ids);
  if (bad) return { ok: false as const, status: 400, error: bad };
  const bytes = base64ToBytes(base64);
  const rej = bytes ? previewRejection(bytes) : "Aperçu illisible";
  if (rej) return { ok: false as const, status: 400, error: rej };
  if (!(await sellableIds(user_id, ids))) return { ok: false as const, status: 404, error: "Photo introuvable, gratuite ou désactivée" };
  const { error } = await db.storage.from(BUCKET).upload(previewKey(user_id, ids), bytes!, { contentType: "image/jpeg", upsert: true });
  if (error) return { ok: false as const, status: 502, error: "Stockage de l'aperçu impossible" };
  return { ok: true as const };
}
