// Relais IA — actions du tableau de bord qui passent par Telegram ou le service role
import { authUser, CORS, db, draftStore, json, loadAccount, sendBusiness, tg, cfg, setCfg, SUPABASE_URL } from "./core.ts";
import { parseReplyId, retryBlockReason, sendValidatedDraft } from "../worker/send_state.ts";
import { reconcileStars, saveStarsPreview, sendManualStarsOffer, sendTestOffer, starsPreviewStatus } from "../worker/stars_db.ts";
import { saveStarsSettings, STARS_SETTINGS_COLUMNS } from "./stars_settings.ts";
import { handleQuality } from "./quality.ts";
import { PROFIT_COLUMNS, profitSummary, validateProfitSettings } from "./profit.ts";
import { DECLINE_EVENT_KINDS, engagementStillValid } from "../worker/profit.ts";
import { contactFunnel, pageFunnel, parseFunnelQuery } from "./funnel.ts";
import { acquisitionSummary, newCode, validateLinkInput } from "./acquisition.ts";

// Lecture paginée (les tables d'usage dépassent vite 1 000 lignes : un comptage tronqué fausserait les coûts).
/**
 * Achat engagé encore valable (même règle que le worker) : dernier clic, demande d'achat explicite ou paiement Stars commencé,
 * postérieur au dernier refus d'offre, refus commercial ou « ne plus contacter ». started : commandes commencées (clic ou
 * paiement Stars), même refusées ensuite ; ordered : contacts ayant reçu une commande Stars (offre présentée).
 */
async function loadEngagement(uid: string): Promise<{ engaged: number[]; started: number[]; ordered: number[] }> {
  const [engagedEv, checkouts, allOrders, declines] = await Promise.all([
    readAll<any>((f, t) => db.from("funnel_events").select("chat_id,kind,created_at").eq("user_id", uid)
      .or("kind.eq.link_click,and(kind.eq.intent,intent.in.(purchase_intent,payment_problem)),kind.eq.payment_problem").order("id").range(f, t)),
    readAll<any>((f, t) => db.from("star_payment_events").select("order_id,created_at").eq("user_id", uid).eq("kind", "pre_checkout_ok").order("id").range(f, t)),
    readAll<any>((f, t) => db.from("star_orders").select("id,chat_id").eq("user_id", uid).order("created_at").range(f, t)),
    readAll<any>((f, t) => db.from("funnel_events").select("chat_id,created_at").eq("user_id", uid).in("kind", DECLINE_EVENT_KINDS).order("id").range(f, t)),
  ]);
  const orderChat = new Map(allOrders.map((o: any) => [o.id, Number(o.chat_id)]));
  const checkoutEv = checkouts.map((e: any) => ({ chat_id: orderChat.get(e.order_id), created_at: e.created_at })).filter((e: any) => !!e.chat_id);
  const latest = (rows: any[]) => {
    const m = new Map<number, string>();
    for (const r of rows) {
      if (r.chat_id === null || r.chat_id === undefined) continue;
      const k = Number(r.chat_id);
      if (!m.has(k) || Date.parse(r.created_at) > Date.parse(m.get(k)!)) m.set(k, r.created_at);
    }
    return m;
  };
  const lastEng = latest([...engagedEv, ...checkoutEv]), lastDecl = latest(declines);
  return {
    engaged: [...lastEng.keys()].filter((id) => engagementStillValid(lastEng.get(id), lastDecl.get(id))),
    started: [...engagedEv.filter((e: any) => e.kind === "link_click" && e.chat_id !== null).map((e: any) => Number(e.chat_id)), ...checkoutEv.map((e: any) => Number(e.chat_id))],
    ordered: allOrders.filter((o: any) => o.chat_id !== null).map((o: any) => Number(o.chat_id)),
  };
}

async function readAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, cap = 50_000): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return out;
}

const ALLOWED_UPDATES = [
  "message", "callback_query", "business_connection", "business_message",
  "edited_business_message", "deleted_business_messages",
  "pre_checkout_query", "purchased_paid_media",
];

async function isAdmin(uid: string) {
  const { data } = await db.from("profiles").select("is_admin").eq("id", uid).maybeSingle();
  return !!data?.is_admin;
}

// Préfixe des réponses incertaines déjà vérifiées par le propriétaire (le statut reste « unconfirmed »).
const MANUAL_CHECK = "Vérifié manuellement";

const OWNER_CATEGORIES = ["ACTIVE", "INTERESTED", "OFFER_DECLINED", "COMMERCIAL_OPTOUT", "NOT_PAID", "DO_NOT_CONTACT"];

async function ownChat(uid: string, chatId: unknown) {
  const id = Number(chatId);
  if (!Number.isSafeInteger(id)) return null;
  const { data } = await db.from("chats").select("*").eq("id", id).eq("user_id", uid).maybeSingle();
  return data;
}

async function statusEvent(uid: string, chat: any, to: string, reason: string) {
  const { error } = await db.from("contact_status_events").insert({ user_id: uid, chat_id: chat.id, from_status: chat.contact_status ?? "ACTIVE", to_status: to, reason: reason.slice(0, 300), source: "owner" });
  if (error) console.error("contact_status_events", error.message);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const user = await authUser(req);
  if (!user) return json({ error: "Non connecté" }, 401);
  const body = await req.json().catch(() => ({}));
  const action = body.action as string;
  const uid = user.id;

  try {
    // Qualité IA : lecture et décisions du propriétaire sur ses propres données (aucun envoi, aucun appel IA).
    if (typeof action === "string" && action.startsWith("quality_")) {
      const res = await handleQuality(action, body, uid);
      if (res) return res;
    }
    switch (action) {
      // ----- Brouillons -----
      case "send_draft": {
        const draftId = parseReplyId(body.reply_id);
        if (!draftId) return json({ error: "reply_id invalide" }, 400);
        const { data: r } = await db.from("replies").select("*").eq("id", draftId).eq("user_id", uid).maybeSingle();
        if (!r || r.status !== "draft") return json({ error: "Brouillon introuvable" }, 404);
        const text = String(body.text ?? r.draft_text ?? "").trim();
        if (!text) return json({ error: "Message vide" }, 400);
        const a = await loadAccount(uid);
        const { data: chat } = await db.from("chats").select("*").eq("id", r.chat_id).maybeSingle();
        if (!a || !chat) return json({ error: "Discussion introuvable" }, 404);
        if (chat.ai_suspended) {
          await db.from("replies").update({ status: "cancelled", error: "IA suspendue (Pas payé) : brouillon annulé" }).eq("id", r.id).eq("status", "draft");
          return json({ error: "IA suspendue pour ce contact : ce brouillon a été annulé. Réponds-lui manuellement si tu le souhaites." }, 409);
        }
        if (a.quota_used >= a.plan.msg_quota) return json({ error: "Quota de messages atteint" }, 402);
        if (!a.connection?.can_reply) return json({ error: "Telegram Business non connecté ou sans droit de réponse" }, 400);
        // Double clic ou deux onglets : un seul envoi (réservation atomique du brouillon).
        const res = await sendValidatedDraft(draftStore(a, chat), r.id, text, () => sendBusiness(a, chat, text, r.id));
        if (res.ok) return json({ ok: true });
        if (res.status === "busy") return json({ error: res.error }, 409);
        if (res.status === "unconfirmed") return json({ error: res.error, unconfirmed: true }, 504);
        return json({ error: "Échec de l'envoi : " + res.error.slice(0, 200) }, 502);
      }
      // ----- Vérification manuelle d'un envoi incertain (Telegram ne permet pas de relire la conversation) -----
      case "resolve_unconfirmed": {
        // Le statut « unconfirmed » n'est JAMAIS converti en livraison confirmée sans preuve Telegram (message_id).
        // « Arrivé » : la réponse reste « unconfirmed », marquée comme vérifiée par le propriétaire (sans preuve).
        // « Pas arrivé » : échec confirmé par le propriétaire (« failed »), rien n'est renvoyé automatiquement.
        // Mises à jour conditionnelles (comparer-et-écrire sur statut + motif lus) : deux clics simultanés → une seule décision.
        const id = parseReplyId(body.reply_id);
        if (!id) return json({ error: "Réponse invalide" }, 400);
        if (typeof body.delivered !== "boolean") return json({ error: "Indique si le message est arrivé (delivered: true ou false)" }, 400);
        const { data: r } = await db.from("replies").select("id,chat_id,status,error").eq("id", id).eq("user_id", uid).maybeSingle();
        if (!r || r.status !== "unconfirmed" || String(r.error ?? "").startsWith(MANUAL_CHECK)) return json({ error: "Aucun envoi incertain à vérifier pour cette réponse" }, 404);
        const now = new Date().toISOString();
        const { data: acts } = await db.from("conversation_actions").select("operation_id,detail,created_at").eq("reply_id", r.id).in("status", ["reserved", "unconfirmed"]).order("created_at", { ascending: false }).limit(1);
        const act = acts?.[0];
        const text = typeof act?.detail?.text === "string" ? act.detail.text : null;
        if (body.delivered) {
          const { data: done } = await db.from("replies").update({ error: `${MANUAL_CHECK} : arrivé selon le propriétaire (${now.slice(0, 16)} UTC), sans preuve Telegram` })
            .eq("id", r.id).eq("user_id", uid).eq("status", "unconfirmed").filter("error", r.error == null ? "is" : "eq", r.error ?? null).select("id");
          if (!done?.length) return json({ error: "Déjà vérifié" }, 409);
          if (act) await db.from("conversation_actions").update({ status: "unconfirmed", error: "Vérifié manuellement : arrivé selon le propriétaire (sans preuve Telegram)", detail: { ...(act.detail ?? {}), manual_check: { delivered: true, at: now } }, updated_at: now }).eq("operation_id", act.operation_id);
          // Historique de la conversation (contexte de l'IA) : le texte vu par le propriétaire, sans identifiant Telegram,
          // daté de l'envoi et non de la vérification : les messages du contact arrivés depuis restent à traiter.
          if (text) await db.from("messages").insert({ user_id: uid, chat_id: r.chat_id, tg_message_id: null, role: "ai", text, created_at: act?.created_at ?? now });
          return json({ ok: true, status: "unconfirmed", verified: "delivered_by_owner" });
        }
        const { data: done } = await db.from("replies").update({ status: "failed", error: "Non reçu selon le propriétaire : rien n'a été renvoyé" })
          .eq("id", r.id).eq("user_id", uid).eq("status", "unconfirmed").filter("error", r.error == null ? "is" : "eq", r.error ?? null).select("id");
        if (!done?.length) return json({ error: "Déjà vérifié" }, 409);
        if (act) await db.from("conversation_actions").update({ status: "failed", error: "Non reçu selon le propriétaire", detail: { ...(act.detail ?? {}), manual_check: { delivered: false, at: now } }, updated_at: now }).eq("operation_id", act.operation_id);
        return json({ ok: true, status: "failed" });
      }
      // ----- Nouvelle tentative d'une réponse en échec (bouton « Réessayer ») -----
      case "retry_failed": {
        const replyId = parseReplyId(body.reply_id);
        if (!replyId) return json({ error: "reply_id invalide" }, 400);
        const { data: r } = await db.from("replies").select("id,chat_id,status,error").eq("id", replyId).eq("user_id", uid).maybeSingle();
        if (!r || r.status !== "failed") return json({ error: "Aucune réponse en échec à reprogrammer" }, 404);
        const blocked = retryBlockReason(r.error);
        if (blocked) return json({ error: blocked }, 409);
        // schedule_reply refuse les contacts suspendus (Pas payé, /stopai) et respecte l'unicité de la réponse ouverte.
        const { data: id, error } = await db.rpc("schedule_reply", { p_user: uid, p_chat: r.chat_id, p_due: new Date().toISOString() });
        if (error) return json({ error: error.message }, 500);
        if (!id) return json({ error: "IA suspendue ou réponse déjà en cours pour ce contact" }, 409);
        await db.from("replies").update({ error: "Reprogrammée par le propriétaire" }).eq("id", r.id).eq("status", "failed");
        return json({ ok: true, reply_id: id });
      }
      case "discard_draft": {
        const draftId = parseReplyId(body.reply_id);
        if (!draftId) return json({ error: "reply_id invalide" }, 400);
        await db.from("replies").update({ status: "cancelled" }).eq("id", draftId).eq("user_id", uid).eq("status", "draft");
        return json({ ok: true });
      }

      // ----- Discussions -----
      case "clear_chat_memory": {
        const { data: chat } = await db.from("chats").select("id").eq("id", body.chat_id).eq("user_id", uid).maybeSingle();
        if (!chat) return json({ error: "Discussion introuvable" }, 404);
        await db.from("messages").delete().eq("chat_id", chat.id);
        await db.from("replies").update({ status: "cancelled" }).eq("chat_id", chat.id).in("status", ["scheduled", "draft"]);
        return json({ ok: true });
      }
      // ----- V6 « Pas payé » : contrôle de l'IA et qualification commerciale (propriétaire du contact uniquement) -----
      // Le contrôle de l'IA (ai_suspended) et la catégorie (contact_status) restent indépendants :
      // changer l'un ne modifie jamais l'autre.
      case "chat_ai_resume": {
        const chat = await ownChat(uid, body.chat_id);
        if (!chat) return json({ error: "Contact introuvable" }, 404);
        if (!chat.ai_suspended) return json({ ok: true, ai_suspended: false });
        // Contact « À examiner » (budget) : la réactivation ouvre un nouveau budget (les appels passés ne comptent plus).
        const fresh = chat.ai_suspended_source === "budget" ? { ai_budget_reset_at: new Date().toISOString() } : {};
        const { error } = await db.from("chats").update({ ai_suspended: false, ai_suspended_at: null, ai_suspended_reason: null, ai_suspended_source: null, resume_requested_at: null, ...fresh })
          .eq("id", chat.id).eq("user_id", uid);
        if (error) throw new Error(error.message);
        await statusEvent(uid, chat, chat.contact_status, "IA réactivée par le propriétaire (la catégorie est conservée)");
        await db.from("events").insert({ user_id: uid, chat_id: chat.id, kind: "ai_resumed" });
        return json({ ok: true, ai_suspended: false });
      }
      case "chat_ai_suspend": {
        const chat = await ownChat(uid, body.chat_id);
        if (!chat) return json({ error: "Contact introuvable" }, 404);
        const reason = String(body.reason ?? "").trim().slice(0, 300) || "Suspension manuelle par le propriétaire";
        const { error } = await db.from("chats").update({ ai_suspended: true, ai_suspended_at: new Date().toISOString(), ai_suspended_reason: reason, ai_suspended_source: "owner" })
          .eq("id", chat.id).eq("user_id", uid);
        if (error) throw new Error(error.message);
        // Aucune réponse IA déjà en file ne doit partir après la suspension.
        await db.from("replies").update({ status: "cancelled", error: "IA suspendue par le propriétaire" }).eq("chat_id", chat.id).in("status", ["scheduled", "generating", "draft"]);
        await statusEvent(uid, chat, chat.contact_status, `IA suspendue par le propriétaire : ${reason}`);
        return json({ ok: true, ai_suspended: true });
      }
      case "chat_set_category": {
        const chat = await ownChat(uid, body.chat_id);
        if (!chat) return json({ error: "Contact introuvable" }, 404);
        const to = String(body.status ?? "");
        if (!OWNER_CATEGORIES.includes(to)) return json({ error: "Catégorie non modifiable manuellement" }, 400);
        if (chat.contact_status === "DO_NOT_CONTACT" && to !== "DO_NOT_CONTACT")
          return json({ error: "Ce contact a demandé à ne plus être contacté : cette demande ne peut pas être levée depuis le tableau de bord." }, 409);
        const reason = String(body.reason ?? "").trim().slice(0, 200) || "Catégorie modifiée par le propriétaire";
        const patch: Record<string, unknown> = { contact_status: to, status_updated_at: new Date().toISOString() };
        if (to === "NOT_PAID" || to === "COMMERCIAL_OPTOUT") Object.assign(patch, { commercial_optout: true, commercial_optout_at: chat.commercial_optout_at ?? new Date().toISOString(), commercial_optout_reason: reason });
        if (to === "DO_NOT_CONTACT") Object.assign(patch, { do_not_contact: true, do_not_contact_at: new Date().toISOString(), commercial_optout: true });
        const { error } = await db.from("chats").update(patch).eq("id", chat.id).eq("user_id", uid);
        if (error) throw new Error(error.message);
        await statusEvent(uid, chat, to, reason);
        return json({ ok: true, contact_status: to, ai_suspended: !!chat.ai_suspended });
      }
      case "send_manual": {
        const chat = await ownChat(uid, body.chat_id);
        if (!chat) return json({ error: "Contact introuvable" }, 404);
        const text = String(body.text ?? "").trim().slice(0, 4000);
        if (!text) return json({ error: "Message vide" }, 400);
        if (chat.do_not_contact) {
          // Demande d'arrêt : on ne relance jamais ; on peut seulement répondre à un nouveau message du contact.
          const { data: last } = await db.from("messages").select("role,created_at").eq("chat_id", chat.id).order("created_at", { ascending: false }).limit(1).maybeSingle();
          const answersNewMessage = last?.role === "contact" && (!chat.do_not_contact_at || new Date(last.created_at) > new Date(chat.do_not_contact_at));
          if (!answersNewMessage) return json({ error: "Ce contact a demandé à ne plus être contacté : tu peux seulement répondre à un nouveau message de sa part." }, 409);
        }
        const a = await loadAccount(uid);
        if (!a?.connection?.is_enabled || !a.connection.can_reply) return json({ error: "Telegram Business non connecté ou sans droit de réponse" }, 400);
        const sent = await tg("sendMessage", { business_connection_id: a.connection.id, chat_id: chat.tg_chat_id, text });
        const now = new Date();
        const resume = Number(a.settings?.resume_minutes ?? 30);
        await db.from("messages").insert({ user_id: uid, chat_id: chat.id, tg_message_id: sent.message_id, role: "owner", text });
        // Comme une réponse depuis Telegram : l'IA marque une pause ; une suspension « Pas payé » reste en place.
        await db.from("chats").update({ last_message_at: now.toISOString(), last_message_preview: text.slice(0, 120), unread: 0, paused_until: new Date(now.getTime() + resume * 60_000).toISOString() }).eq("id", chat.id);
        // « generating » aussi : le worker vérifie l'annulation juste avant l'envoi (aucune réponse IA concurrente).
        await db.from("replies").update({ status: "cancelled", error: "Vous avez répondu vous-même" }).eq("chat_id", chat.id).in("status", ["scheduled", "generating", "draft"]);
        await db.from("events").insert({ user_id: uid, chat_id: chat.id, kind: "owner" });
        return json({ ok: true, message_id: sent.message_id, ai_suspended: !!chat.ai_suspended });
      }
      case "cancel_scheduled": {
        await db.from("replies").update({ status: "cancelled", error: "Annulée depuis le tableau de bord" })
          .eq("chat_id", body.chat_id).eq("user_id", uid).eq("status", "scheduled");
        return json({ ok: true });
      }

      // ----- Telegram Stars : réglages de vente et budget IA (administrateur uniquement) -----
      case "stars_settings_save": {
        const r = await saveStarsSettings({
          isAdmin,
          async update(id, patch) {
            const { data, error } = await db.from("bot_settings").update(patch).eq("user_id", id).select(STARS_SETTINGS_COLUMNS).maybeSingle();
            if (error) throw new Error(error.message);
            return data;
          },
        }, uid, body);
        return r.status === 200 ? json({ ok: true, settings: r.settings }) : json({ error: r.error }, r.status);
      }
      // ----- Rentabilité : budget IA par contact et évocation des offres (administrateur uniquement) -----
      case "profit_settings_save": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé : réservé aux administrateurs" }, 403);
        let patch;
        const { data: cur, error: ce } = await db.from("bot_settings").select("contact_budget_mode").eq("user_id", uid).maybeSingle();
        if (ce) throw new Error(ce.message);
        try { patch = validateProfitSettings(body, (cur as any)?.contact_budget_mode ?? null); } catch (e) { return json({ error: (e as Error).message }, 400); }
        const { data, error } = await db.from("bot_settings").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", uid).select(PROFIT_COLUMNS).maybeSingle();
        if (error) throw new Error(error.message);
        if (!data) return json({ error: "Réglages introuvables pour ce compte" }, 404);
        return json({ ok: true, settings: data });
      }
      // ----- Rentabilité : statistiques du compte connecté (ses propres contacts uniquement) -----
      // ----- Provenance Instagram → Telegram : liens suivis par emplacement (aucune donnée personnelle) -----
      case "acquisition_links": {
        const { data, error } = await db.from("acquisition_links").select("id,code,source,placement,label,target_url,prefill,active,created_at").eq("user_id", uid).order("id");
        if (error) throw new Error(error.message);
        return json({ ok: true, links: (data ?? []).map((l: any) => ({ ...l, url: `${SUPABASE_URL}/functions/v1/go?a=${l.code}` })) });
      }
      case "acquisition_link_save": {
        // Désactivation seulement (jamais de suppression : l'historique des clics reste).
        if (body.id) {
          const { error } = await db.from("acquisition_links").update({ active: !!body.active }).eq("id", Number(body.id)).eq("user_id", uid);
          if (error) throw new Error(error.message);
          return json({ ok: true });
        }
        const v = validateLinkInput(body);
        if (typeof v === "string") return json({ error: v }, 400);
        const { data, error } = await db.from("acquisition_links").insert({ user_id: uid, code: newCode(), source: v.source, placement: v.placement, label: v.label, target_url: `https://t.me/${v.username}`, prefill: v.prefill }).select("id,code").single();
        if (error) return json({ error: error.code === "23505" ? "Cette phrase pré-remplie est déjà utilisée par un autre lien actif" : error.message }, 400);
        return json({ ok: true, id: data.id, url: `${SUPABASE_URL}/functions/v1/go?a=${data.code}` });
      }
      case "acquisition_stats": {
        const days = Math.min(365, Math.max(1, Number(body.days) || 30));
        const since = new Date(Date.now() - days * 864e5).toISOString();
        const { data: links, error: le } = await db.from("acquisition_links").select("id,label,source,placement,active").eq("user_id", uid).order("id");
        if (le) throw new Error(le.message);
        const ids = (links ?? []).map((l: any) => l.id);
        const [clicks, chats, orders] = await Promise.all([
          ids.length ? readAll<any>((f, t) => db.from("acquisition_clicks").select("link_id").in("link_id", ids).gte("created_at", since).order("id").range(f, t)) : Promise.resolve([]),
          readAll<any>((f, t) => db.from("chats").select("id,acquisition_link_id").eq("user_id", uid).gte("created_at", since).order("id").range(f, t)),
          readAll<any>((f, t) => db.from("star_orders").select("chat_id,source,status,star_count,paid_at").eq("user_id", uid).gte("created_at", since).order("created_at").range(f, t)),
        ]);
        return json({ ok: true, days, ...acquisitionSummary({ links: links ?? [], clicks, chats, orders }) });
      }
      case "profit_stats": {
        const days = Math.min(365, Math.max(1, Number(body.days) || 30));
        const since = new Date(Date.now() - days * 864e5).toISOString();
        const [chats, usage, events, orders, payments, manualSales, previews, eng] = await Promise.all([
          readAll<any>((f, t) => db.from("chats").select("id,title,contact_status,ai_suspended,ai_suspended_source,ai_suspended_reason,ai_budget_reset_at,do_not_contact,handoff_open").eq("user_id", uid).order("id").range(f, t)),
          readAll<any>((f, t) => db.from("ai_usage").select("chat_id,estimated_usd,error_category,created_at").eq("user_id", uid).eq("outcome", "ok").gte("created_at", since).order("id").range(f, t)),
          readAll<any>((f, t) => db.from("funnel_events").select("chat_id,kind").eq("user_id", uid).in("kind", ["offer_presented", "stars_offer_presented", "budget_would_suspend", "soft_offer_attempt"]).gte("created_at", since).order("id").range(f, t)),
          readAll<any>((f, t) => db.from("star_orders").select("chat_id,status,star_count").eq("user_id", uid).gte("created_at", since).order("created_at").range(f, t)),
          readAll<any>((f, t) => db.from("payments").select("chat_id,amount,currency").eq("user_id", uid).eq("status", "confirmed").gte("confirmed_at", since).order("id").range(f, t)),
          readAll<any>((f, t) => db.from("crm_manual_sales").select("chat_id,amount_cents").eq("user_id", uid).gte("created_at", since).order("created_at").range(f, t)),
          // Parcours commercial par contact (toutes périodes) : preview envoyée, achat engagé, commande commencée.
          readAll<any>((f, t) => db.from("media_send_history").select("contact_id").eq("user_id", uid).eq("kind", "free_preview").eq("delivery_status", "sent").order("id").range(f, t)),
          loadEngagement(uid),
        ]);
        const ids = (k: string[]) => events.filter((e: any) => k.includes(e.kind) && e.chat_id !== null).map((e: any) => Number(e.chat_id));
        // Seuils enregistrés : estimation de ce qu'ils auraient évité sur la période (lecture seule).
        const { data: ps } = await db.from("bot_settings").select("contact_max_calls,contact_max_usd,contact_interest_factor").eq("user_id", uid).maybeSingle();
        const limits = ps ? { maxCalls: ps.contact_max_calls ?? null, maxUsd: ps.contact_max_usd === null || ps.contact_max_usd === undefined ? null : Number(ps.contact_max_usd), interestFactor: Math.max(1, Number(ps.contact_interest_factor ?? 1)), engagedFactor: 3 } : undefined;
        return json({ ok: true, days, ...profitSummary({
          chats, usage, orders, payments, manualSales,
          offeredChatIds: ids(["offer_presented", "stars_offer_presented"]),
          simulatedChatIds: ids(["budget_would_suspend"]),
          softOfferChatIds: ids(["soft_offer_attempt"]),
          limits,
          previewChatIds: previews.filter((x: any) => x.contact_id !== null).map((x: any) => Number(x.contact_id)),
          engagedChatIds: eng.engaged,
          orderStartedChatIds: eng.started,
        }) });
      }
      // ----- Parcours commercial : TOUS les contacts du compte connecté, paginés, avec recherche et filtres -----
      // Lecture légère : les appels IA sont agrégés dans la base (une ligne par contact), jamais lus un par un.
      case "contact_funnel": {
        const q = parseFunnelQuery(body);
        const [chats, usageRes, previews, offers, eng, payments, paidOrders, ps] = await Promise.all([
          readAll<any>((f, t) => db.from("chats").select("id,title,contact_status,ai_suspended,ai_suspended_source,ai_suspended_reason,ai_budget_reset_at,do_not_contact").eq("user_id", uid).order("id").range(f, t)),
          db.rpc("contact_usage_by_chat", { p_user: uid }),
          readAll<any>((f, t) => db.from("media_send_history").select("contact_id").eq("user_id", uid).eq("kind", "free_preview").eq("delivery_status", "sent").order("id").range(f, t)),
          readAll<any>((f, t) => db.from("funnel_events").select("chat_id").eq("user_id", uid).in("kind", ["offer_presented", "stars_offer_presented"]).order("id").range(f, t)),
          loadEngagement(uid),
          readAll<any>((f, t) => db.from("payments").select("chat_id").eq("user_id", uid).eq("status", "confirmed").order("id").range(f, t)),
          readAll<any>((f, t) => db.from("star_orders").select("chat_id").eq("user_id", uid).in("status", ["paid", "delivered", "delivery_failed"]).order("created_at").range(f, t)),
          db.from("bot_settings").select("contact_max_calls,contact_interest_factor").eq("user_id", uid).maybeSingle(),
        ]);
        if (usageRes.error) throw new Error(`Consommation par contact indisponible : ${usageRes.error.message}`);
        const nn = (rows: any[], k: string) => rows.filter((r) => r[k] !== null && r[k] !== undefined).map((r) => Number(r[k]));
        const rows = contactFunnel({
          chats, usage: (usageRes.data ?? []) as any[],
          previewChatIds: nn(previews, "contact_id"), offeredChatIds: [...nn(offers, "chat_id"), ...eng.ordered],
          engagedChatIds: eng.engaged, orderStartedChatIds: eng.started,
          buyerChatIds: [...nn(payments, "chat_id"), ...nn(paidOrders, "chat_id")],
          limits: ps.data ? { maxCalls: ps.data.contact_max_calls ?? null, interestFactor: Math.max(1, Number(ps.data.contact_interest_factor ?? 1)), engagedFactor: 3 } : null,
        });
        return json({ ok: true, ...pageFunnel(rows, q) });
      }
      // ----- Telegram Stars : vérification d'un achat auprès de l'historique officiel du bot -----
      case "stars_reconcile": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé : réservé aux administrateurs" }, 403);
        return json(await reconcileStars(uid));
      }
      // ----- Telegram Stars : envoi MANUEL d'une offre au seul compte de test autorisé -----
      case "stars_send_test_offer": {
        const chatId = Number(body.chat_id), offerId = Number(body.offer_id);
        if (!Number.isInteger(chatId) || !Number.isInteger(offerId)) return json({ error: "Paramètres invalides" }, 400);
        const r = await sendTestOffer(uid, await isAdmin(uid), chatId, offerId);
        return r.ok ? json(r) : json({ error: r.error, order_id: (r as any).order_id ?? null, telegram_message_id: (r as any).telegram_message_id ?? null }, r.status);
      }
      // ----- Telegram Stars : offre MANUELLE du propriétaire (photo ou pack, prix au choix) dans UNE discussion -----
      case "stars_manual_offer": {
        const chatId = Number(body.chat_id);
        if (!Number.isInteger(chatId)) return json({ error: "Paramètres invalides" }, 400);
        const ids = Array.isArray(body.media_ids) ? body.media_ids.map(Number) : [];
        if (ids.some((x: number) => !Number.isInteger(x))) return json({ error: "Paramètres invalides" }, 400);
        const offerId = body.offer_id === null || body.offer_id === undefined || body.offer_id === "" ? null : Number(body.offer_id);
        if (offerId !== null && !Number.isInteger(offerId)) return json({ error: "Paramètres invalides" }, 400);
        const price = body.star_count === null || body.star_count === undefined || body.star_count === "" ? null : Number(body.star_count);
        // Discussion du compte connecté uniquement (vérifié dans la requête : user_id = uid).
        const r = await sendManualStarsOffer(uid, chatId, {
          requestId: String(body.request_id ?? ""), confirmed: body.confirmed === true, offerId, mediaIds: offerId === null ? ids : [],
          starCount: price, title: typeof body.title === "string" ? body.title : null, description: typeof body.description === "string" ? body.description : null,
        });
        return r.ok ? json(r) : json({ error: r.error }, r.status);
      }
      // ----- Telegram Stars : aperçu flouté d'une offre (fabriqué par le navigateur, contrôlé ici) -----
      case "stars_preview_status": {
        const r = await starsPreviewStatus(uid, Array.isArray(body.media_ids) ? body.media_ids.map(Number) : []);
        return r.ok ? json(r) : json({ error: r.error }, r.status);
      }
      case "stars_preview_save": {
        if (typeof body.jpeg !== "string" || body.jpeg.length > 40_000) return json({ error: "Aperçu invalide" }, 400);
        const r = await saveStarsPreview(uid, Array.isArray(body.media_ids) ? body.media_ids.map(Number) : [], body.jpeg);
        return r.ok ? json(r) : json({ error: r.error }, r.status);
      }
      // ----- Telegram Stars : contact de test (un seul à la fois, administrateur uniquement) -----
      case "stars_test_set": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé : réservé aux administrateurs" }, 403);
        const chatId = Number(body.chat_id);
        if (!Number.isInteger(chatId) || typeof body.on !== "boolean") return json({ error: "Paramètres invalides" }, 400);
        const { data: chat } = await db.from("chats").select("id,tg_chat_id,do_not_contact").eq("id", chatId).eq("user_id", uid).maybeSingle();
        if (!chat) return json({ error: "Contact introuvable" }, 404);
        const { data: st } = await db.from("bot_settings").select("stars_test_tg_user_id").eq("user_id", uid).maybeSingle();
        if (body.on && Number(chat.tg_chat_id) !== Number(st?.stars_test_tg_user_id ?? 0))
          return json({ error: "Seul le compte Telegram de test explicitement autorisé peut être marqué comme contact de test." }, 400);
        if (body.on && chat.do_not_contact) return json({ error: "Ce contact a demandé à ne plus être contacté : il ne peut pas servir de contact de test." }, 400);
        if (body.on) await db.from("chats").update({ stars_test: false }).eq("user_id", uid).eq("stars_test", true).neq("id", chatId);
        const { data: row, error } = await db.from("chats").update({ stars_test: body.on }).eq("id", chatId).eq("user_id", uid).select("id,stars_test").single();
        if (error) throw new Error(error.message);
        return json({ ok: true, chat_id: row.id, stars_test: row.stars_test });
      }
      // ----- Telegram Stars : remboursement à l'initiative du propriétaire -----
      case "stars_refund": {
        const { data: o } = await db.from("star_orders").select("id,status,delivery,telegram_payment_charge_id,payer_tg_id,star_count,chat_id")
          .eq("id", String(body.order_id ?? "")).eq("user_id", uid).maybeSingle();
        if (!o) return json({ error: "Commande introuvable" }, 404);
        if (!["paid", "delivered", "delivery_failed"].includes(o.status)) return json({ error: "Seule une commande payée peut être remboursée" }, 400);
        // Les achats de médias payants (sendPaidMedia) ne fournissent pas d'identifiant de paiement remboursable par le bot.
        if (o.delivery !== "invoice_link" || !o.telegram_payment_charge_id || o.telegram_payment_charge_id.startsWith("paid_media:") || !o.payer_tg_id)
          return json({ error: "Remboursement automatique impossible pour cet achat (média payant Telegram) : à traiter depuis Telegram." }, 400);
        try {
          await tg("refundStarPayment", { user_id: o.payer_tg_id, telegram_payment_charge_id: o.telegram_payment_charge_id });
        } catch (e) {
          await db.from("star_payment_events").insert({ user_id: uid, order_id: o.id, kind: "refund_failed", detail: { error: String((e as Error).message).slice(0, 200) } });
          return json({ error: "Telegram a refusé le remboursement : " + String((e as Error).message).slice(0, 150) }, 400);
        }
        await db.from("star_orders").update({ status: "refunded", refunded_at: new Date().toISOString() }).eq("id", o.id);
        await db.from("star_payment_events").insert({ user_id: uid, order_id: o.id, kind: "refund_requested", star_count: o.star_count });
        await db.from("funnel_events").insert({ user_id: uid, chat_id: o.chat_id, kind: "stars_refunded", detail: { order_id: o.id, star_count: o.star_count } });
        return json({ ok: true });
      }

      // ----- Telegram -----
      case "refresh_rights": {
        const a = await loadAccount(uid);
        if (!a?.connection) return json({ error: "Aucune connexion Telegram Business reçue pour l'instant" }, 404);
        const bc = await tg("getBusinessConnection", { business_connection_id: a.connection.id });
        const can_reply = bc.rights ? !!bc.rights.can_reply : !!bc.can_reply;
        await db.from("business_connections").update({ can_reply, is_enabled: !!bc.is_enabled, updated_at: new Date().toISOString() })
          .eq("id", a.connection.id);
        return json({ ok: true, can_reply, is_enabled: !!bc.is_enabled });
      }
      case "unlink_telegram": {
        await db.from("telegram_links").update({
          telegram_user_id: null, telegram_username: null, telegram_name: null, linked_at: null,
          link_code: crypto.randomUUID().replaceAll("-", "").slice(0, 20),
        }).eq("user_id", uid);
        return json({ ok: true });
      }

      // ----- RGPD -----
      case "delete_my_data": {
        await db.from("chats").delete().eq("user_id", uid); // cascade : messages, réponses
        await db.from("examples").delete().eq("user_id", uid);
        await db.from("instructions").delete().eq("user_id", uid);
        await db.from("links").delete().eq("user_id", uid);
        return json({ ok: true });
      }
      case "delete_account": {
        await db.auth.admin.deleteUser(uid); // cascade sur toutes les tables
        return json({ ok: true });
      }

      // ----- Admin -----
      case "admin_status": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé" }, 403);
        const token = await cfg("telegram_bot_token");
        let webhook: any = null;
        if (token) webhook = await tg("getWebhookInfo", {}).catch((e) => ({ error: String(e.message) }));
        return json({
          bot_username: await cfg("bot_username"),
          has_token: !!token,
          has_anthropic_key: !!(await cfg("anthropic_api_key")),
          model: await cfg("anthropic_model"),
          ai_provider: (await cfg("ai_provider")) || "anthropic",
          has_openai_key: !!Deno.env.get("OPENAI_API_KEY"),
          openai_model: (await cfg("openai_model")) || "gpt-5.4-mini",
          has_notrack_key: !!Deno.env.get("NOTRACK_API_KEY"),
          webhook,
        });
      }
      case "admin_save": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé" }, 403);
        const out: any = {};
        if (body.anthropic_api_key) {
          const key = String(body.anthropic_api_key).trim();
          const model = String(body.anthropic_model || (await cfg("anthropic_model")) || "claude-haiku-5-5");
          const r = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
            body: JSON.stringify({ model, max_tokens: 5, messages: [{ role: "user", content: "Réponds OK" }] }),
          });
          if (!r.ok) {
            const j = await r.json().catch(() => ({}));
            return json({ error: `Clé ou modèle Anthropic refusé : ${j?.error?.message ?? r.status}` }, 400);
          }
          await setCfg("anthropic_api_key", key);
          out.anthropic = "ok";
        }
        if (body.anthropic_model) { await setCfg("anthropic_model", String(body.anthropic_model).trim()); out.model = "ok"; }
        if (body.openai_model) {
          const model = String(body.openai_model).trim();
          if (!["gpt-5.4-mini", "gpt-5.4"].includes(model))
            return json({ error: "Modèle OpenAI non autorisé" }, 400);
          await setCfg("openai_model", model);
          out.openai_model = "ok";
        }
        if (body.ai_provider) {
          const provider = String(body.ai_provider).trim();
          if (!["anthropic", "openai", "notrack"].includes(provider))
            return json({ error: "Fournisseur IA inconnu" }, 400);
          if (provider === "openai" && !Deno.env.get("OPENAI_API_KEY"))
            return json({ error: "Définis d'abord OPENAI_API_KEY dans les secrets Supabase Edge Functions" }, 400);
          if (provider === "notrack" && !Deno.env.get("NOTRACK_API_KEY"))
            return json({ error: "Ajoute NOTRACK_API_KEY dans Supabase Edge Functions → Secrets" }, 400);
          if (provider === "anthropic" && !(await cfg("anthropic_api_key")))
            return json({ error: "Aucune clé Anthropic configurée" }, 400);
          await setCfg("ai_provider", provider);
          out.ai_provider = provider;
        }
        if (body.telegram_bot_token) {
          const token = String(body.telegram_bot_token).trim();
          const me = await tg("getMe", {}, token);
          if (!me.can_connect_to_business) {
            return json({ error: "Ce bot n'a pas le mode Business activé. Dans @BotFather : Bot Settings → Business Mode → Turn on." }, 400);
          }
          await tg("setWebhook", {
            url: `${SUPABASE_URL}/functions/v1/telegram-webhook`,
            secret_token: await cfg("webhook_secret"),
            allowed_updates: ALLOWED_UPDATES,
            drop_pending_updates: true,
          }, token);
          await tg("setMyCommands", {
            commands: [
              { command: "learn", description: "Enseigner une consigne de style" },
              { command: "status", description: "État de ton assistant" },
              { command: "terms", description: "Conditions d'achat (Telegram Stars)" },
              { command: "paysupport", description: "Aide pour un paiement en Stars" },
            ],
          }, token).catch(() => {});
          await setCfg("telegram_bot_token", token);
          await setCfg("bot_username", me.username);
          out.bot_username = me.username;
        }
        return json({ ok: true, ...out });
      }
      default:
        return json({ error: "Action inconnue" }, 400);
    }
  } catch (e) {
    console.error(action, e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
