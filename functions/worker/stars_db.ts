// Relais IA V4 — branchement réel des paiements Stars (base Supabase + Telegram).
// Utilisé par telegram-webhook. La logique de décision est dans stars.ts (testée avec des simulations).
import { db, tg } from "./core.ts";
import { handlePaymentUpdate, matchStarTransactions, type PaymentDeps, type PaymentOutcome, paymentDiagnostic, type ReconOrder, type StarTx } from "./stars.ts";

const BUCKET = "relais-preview-media";

async function track(user_id: string, chat_id: number | null, kind: string, detail: Record<string, unknown>) {
  const { error } = await db.from("funnel_events").insert({ user_id, chat_id, kind, detail });
  if (error) console.error("funnel_events", kind, error.message);
}

async function ownerChat(user_id: string): Promise<number | null> {
  const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("user_id", user_id).maybeSingle();
  if (!link?.telegram_user_id) return null;
  const { data: bc } = await db.from("business_connections").select("user_chat_id").eq("telegram_user_id", link.telegram_user_id).maybeSingle();
  return bc?.user_chat_id ?? null;
}

export function paymentDeps(): PaymentDeps {
  return {
    async findOrder(payload) {
      if (!payload) return null;
      const { data: o } = await db.from("star_orders")
        .select("id,user_id,chat_id,offer_id,payload,delivery,star_count,status,telegram_payment_charge_id,payer_tg_id,star_offers(active,star_offer_media(position,media_items(id,storage_path,kind))),chats(tg_chat_id)")
        .eq("payload", payload).maybeSingle();
      if (!o) return null;
      const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("user_id", o.user_id).maybeSingle();
      const { data: bc } = link?.telegram_user_id
        ? await db.from("business_connections").select("id").eq("telegram_user_id", link.telegram_user_id).eq("is_enabled", true).maybeSingle()
        : { data: null };
      const offer: any = (o as any).star_offers;
      return {
        ...(o as any),
        offer_active: !!offer?.active,
        media: (offer?.star_offer_media ?? []).sort((x: any, y: any) => x.position - y.position)
          .map((x: any) => ({ id: x.media_items.id, ref: x.media_items.storage_path, kind: x.media_items.kind })),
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
      for (const m of o.media) {
        // Chaque média d'une commande n'est envoyé qu'une fois (identifiant d'opération unique).
        const op = `star:${o.id}:${m.id}`;
        const { error: rerr } = await db.from("conversation_actions").insert({ user_id: (o as any).user_id, chat_id: o.chat_id, operation_id: op, action: "DELIVER_STARS_ORDER", status: "reserved", media_ref: m.ref });
        if (rerr?.code === "23505") continue;
        if (rerr) throw new Error(rerr.message);
        const { data: signed } = await db.storage.from(BUCKET).createSignedUrl(m.ref, 300);
        if (!signed?.signedUrl) throw new Error("Média indisponible dans le stockage");
        const res = await tg(m.kind === "video" ? "sendVideo" : "sendPhoto", { business_connection_id: o.connection_id, chat_id: o.tg_chat_id, [m.kind === "video" ? "video" : "photo"]: signed.signedUrl, protect_content: true });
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
  const botBalance = await tg("getMyStarBalance", {}).then((r: any) => r?.amount ?? null).catch(() => null);
  let businessBalance: number | string | null = null;
  const { data: link } = await db.from("telegram_links").select("telegram_user_id").eq("user_id", user_id).maybeSingle();
  const { data: bc } = link?.telegram_user_id ? await db.from("business_connections").select("id").eq("telegram_user_id", link.telegram_user_id).maybeSingle() : { data: null };
  if (bc?.id) businessBalance = await tg("getBusinessAccountStarBalance", { business_connection_id: bc.id }).then((r: any) => r?.amount ?? null)
    .catch((e: Error) => `indisponible (${String(e.message).slice(0, 120)})`);
  const { data: recent } = await db.from("star_payment_events").select("kind,detail,created_at").eq("user_id", user_id)
    .gte("created_at", since).order("created_at", { ascending: false }).limit(20);
  const { data: diag } = await db.from("star_payment_events").select("kind,detail,created_at").eq("kind", "diagnostic")
    .gte("created_at", since).order("created_at", { ascending: false }).limit(10);
  return { bot_transactions_seen: tx.length, matched, bot_balance: botBalance, business_balance: businessBalance, recent_events: recent ?? [], diagnostics: diag ?? [] };
}
