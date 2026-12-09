// Relais IA — webhook Telegram (Business + messages privés au bot)
import { type AcqLink, matchAcquisition } from "./acquisition.ts";
import { cfg, db, draftStore, effectiveMode, loadAccount, sendBusiness, tg } from "./core.ts";
import { sendValidatedDraft } from "../worker/send_state.ts";
import { detectResumeRequest } from "../worker/nopay.ts";
import { budgetOfferRequest } from "../worker/budget_offer.ts";
import { budgetSuspensionLiftable } from "../worker/profit.ts";
import { handleStarsUpdate, logPaymentDiagnostics } from "../worker/stars_db.ts";
import { starsTextsFor } from "../worker/stars.ts";

const HELP =
  "Bonjour 👋 Je suis l'assistant Relais IA.\n\n" +
  "• Lie ton compte depuis ton tableau de bord (bouton « Lier Telegram »).\n" +
  "• Puis ajoute-moi dans Telegram : Réglages → Telegram Business → Chatbots.\n\n" +
  "Commandes :\n/learn ta consigne — enseigner une préférence de style\n/status — état de ton assistant";

function msgText(m: any): string {
  if (m.text) return m.text;
  if (m.caption) return m.caption;
  if (m.photo) return "[photo]";
  if (m.video) return "[vidéo]";
  if (m.voice) return "[message vocal]";
  if (m.video_note) return "[vidéo ronde]";
  if (m.sticker) return `[sticker ${m.sticker.emoji ?? ""}]`;
  if (m.document) return "[fichier]";
  if (m.audio) return "[audio]";
  if (m.location) return "[position]";
  return "[message]";
}

async function userByTelegramId(tgId: number): Promise<string | null> {
  const { data } = await db.from("telegram_links").select("user_id").eq("telegram_user_id", tgId).maybeSingle();
  return data?.user_id ?? null;
}

// ---------- Messages privés envoyés au bot ----------
async function handlePrivate(m: any) {
  const from = m.from;
  const text: string = (m.text ?? "").trim();
  const reply = (t: string) => tg("sendMessage", { chat_id: m.chat.id, text: t });

  const linkMatch = text.match(/^\/(?:start|link)\s+([A-Za-z0-9_-]{8,64})$/);
  if (linkMatch) {
    const code = linkMatch[1];
    const { data: link } = await db.from("telegram_links").select("user_id").eq("link_code", code).maybeSingle();
    if (!link) return reply("❌ Code invalide ou expiré. Génère un nouveau lien depuis ton tableau de bord.");
    // un compte Telegram ne peut être lié qu'à un seul compte Relais
    await db.from("telegram_links").update({ telegram_user_id: null, telegram_username: null, telegram_name: null, linked_at: null })
      .eq("telegram_user_id", from.id).neq("user_id", link.user_id);
    await db.from("telegram_links").update({
      telegram_user_id: from.id,
      telegram_username: from.username ?? null,
      telegram_name: [from.first_name, from.last_name].filter(Boolean).join(" "),
      linked_at: new Date().toISOString(),
      link_code: crypto.randomUUID().replaceAll("-", "").slice(0, 20),
    }).eq("user_id", link.user_id);
    return reply(
      "✅ Ton compte est lié !\n\nDernière étape : dans Telegram, ouvre Réglages → Telegram Business → Chatbots, " +
        "ajoute ce bot et autorise-le à répondre aux messages. Ensuite, reviens sur ton tableau de bord.",
    );
  }

  // Exigences Telegram pour les paiements en Stars : conditions, support, assistance paiement.
  if (/^\/(terms|paysupport|support)\b/.test(text)) {
    // Vente ouverte, ou mode test pour le compte de test autorisé : les textes du propriétaire (pas le repli générique).
    const { data: rows } = await db.from("bot_settings").select("stars_enabled,stars_test_tg_user_id,stars_terms_text,stars_support_text")
      .or(`stars_enabled.eq.true,stars_test_tg_user_id.eq.${Number(from.id)}`).limit(10);
    const s = starsTextsFor(rows ?? [], Number(from.id));
    if (text.startsWith("/terms")) return reply(s?.stars_terms_text || "Conditions d'achat : contenus numériques payés en Telegram Stars, livrés dans la discussion après confirmation du paiement par Telegram. Pour toute question : /paysupport");
    return reply(s?.stars_support_text || "Pour un problème de paiement en Stars, écris ici ta question avec la date de l'achat : le propriétaire te répondra. Un remboursement est possible en cas de contenu non livré.");
  }
  const uid = await userByTelegramId(from.id);
  if (text.startsWith("/learn")) {
    if (!uid) return reply("Lie d'abord ton compte depuis ton tableau de bord.");
    const a = await loadAccount(uid);
    if (!a?.plan.learning) return reply("L'apprentissage est réservé aux abonnements Pro et Scale.");
    const consigne = text.replace(/^\/learn(@\w+)?/, "").trim();
    if (consigne.length < 3) return reply("Exemple : /learn Je tutoie mes contacts et je réponds en 1 à 3 phrases.");
    await db.from("instructions").insert({ user_id: uid, text: consigne.slice(0, 1000), source: "telegram" });
    return reply("🧠 Consigne enregistrée. Elle s'applique dès la prochaine réponse.");
  }
  if (text.startsWith("/status")) {
    if (!uid) return reply("Aucun compte lié. Utilise le bouton « Lier Telegram » de ton tableau de bord.");
    const a = await loadAccount(uid);
    if (!a) return reply("Compte introuvable.");
    const modes: Record<string, string> = { observation: "Observation", validation: "Validation avant envoi", auto: "Automatique" };
    return reply(
      `Mode : ${modes[a.settings?.mode] ?? a.settings?.mode}\nMessages : ${a.quota_used} / ${a.plan.msg_quota}\n` +
        `Telegram Business : ${a.connection ? (a.connection.can_reply ? "connecté ✅" : "connecté, sans droit de réponse ⚠️") : "non connecté ❌"}`,
    );
  }
  return reply(HELP);
}

// ---------- Boutons des brouillons ----------
async function handleCallback(q: any) {
  const m = String(q.data ?? "").match(/^d:(\d+):(s|x)$/);
  const answer = (t: string) => tg("answerCallbackQuery", { callback_query_id: q.id, text: t }).catch(() => {});
  if (!m) return answer("Action inconnue");
  const uid = await userByTelegramId(q.from.id);
  const { data: r } = await db.from("replies").select("*").eq("id", Number(m[1])).maybeSingle();
  if (!uid || !r || r.user_id !== uid) return answer("Brouillon introuvable");
  if (r.status !== "draft") return answer("Ce brouillon a déjà été traité");
  const editMsg = (t: string) =>
    q.message ? tg("editMessageText", { chat_id: q.message.chat.id, message_id: q.message.message_id, text: t.slice(0, 4000) }).catch(() => {}) : null;

  if (m[2] === "x") {
    await db.from("replies").update({ status: "cancelled" }).eq("id", r.id);
    await editMsg(`🗑 Brouillon ignoré.\n\n${r.draft_text}`);
    return answer("Ignoré");
  }
  const a = await loadAccount(uid);
  const { data: chat } = await db.from("chats").select("*").eq("id", r.chat_id).maybeSingle();
  if (!a || !chat) return answer("Discussion introuvable");
  if (chat.ai_suspended) {
    await db.from("replies").update({ status: "cancelled", error: "IA suspendue (Pas payé) : brouillon annulé" }).eq("id", r.id).eq("status", "draft");
    await editMsg(`⏸️ Brouillon annulé : l'IA est suspendue pour ${chat.title ?? "ce contact"} (${chat.ai_suspended_source === "budget" ? "À examiner" : "Pas payé"}). Réponds-lui toi-même si tu le souhaites.`);
    return answer("IA suspendue : brouillon annulé");
  }
  if (a.quota_used >= a.plan.msg_quota) return answer("Quota de messages atteint");
  // Double clic ou deux appareils : un seul envoi (réservation atomique du brouillon).
  const res = await sendValidatedDraft(draftStore(a, chat), r.id, r.draft_text, () => sendBusiness(a, chat, r.draft_text, r.id));
  if (res.ok) {
    await editMsg(`✅ Envoyé à ${chat.title ?? "ton contact"} :\n\n${r.draft_text}`);
    return answer("Envoyé");
  }
  if (res.status === "busy") return answer("Ce brouillon est déjà en cours d'envoi");
  if (res.status === "unconfirmed") {
    await editMsg(`⚠️ Envoi non confirmé à ${chat.title ?? "ton contact"} : Telegram n'a pas répondu à temps. Vérifie la conversation avant de renvoyer quoi que ce soit.\n\n${r.draft_text}`);
    return answer("Envoi non confirmé : vérifie la conversation");
  }
  return answer("Échec de l'envoi : " + res.error.slice(0, 150));
}

// ---------- Connexion Business ----------
async function handleConnection(bc: any) {
  const can_reply = bc.rights ? !!bc.rights.can_reply : !!bc.can_reply;
  await db.from("business_connections").upsert({
    id: bc.id,
    telegram_user_id: bc.user.id,
    user_chat_id: bc.user_chat_id,
    can_reply,
    is_enabled: !!bc.is_enabled,
    updated_at: new Date().toISOString(),
  });
  const uid = await userByTelegramId(bc.user.id);
  if (!bc.is_enabled) return;
  await tg("sendMessage", {
    chat_id: bc.user_chat_id,
    text: uid
      ? (can_reply
        ? "✅ Telegram Business connecté. Ton assistant peut maintenant répondre selon le mode choisi dans ton tableau de bord."
        : "⚠️ Connecté, mais le bot n'a pas le droit de répondre. Active « Répondre aux messages » dans les réglages du chatbot.")
      : "Connexion reçue, mais ce compte Telegram n'est lié à aucun compte Relais. Clique sur « Lier Telegram » depuis ton tableau de bord.",
  }).catch(() => {});
}

// ---------- Messages Business ----------
async function handleBusinessMessage(m: any) {
  if (m.sender_business_bot) return; // envoyé par un bot (nous-mêmes)
  const { data: bc } = await db.from("business_connections").select("*").eq("id", m.business_connection_id).maybeSingle();
  if (!bc) return;
  const uid = await userByTelegramId(bc.telegram_user_id);
  if (!uid) return;
  if (m.chat.type !== "private") return;

  const isOwner = m.from?.id === bc.telegram_user_id;
  const text = msgText(m);
  const now = new Date();
  const c = m.chat;
  const title = [c.first_name, c.last_name].filter(Boolean).join(" ") || c.title || c.username || String(c.id);

  const { data: chat } = await db.from("chats").upsert(
    { user_id: uid, tg_chat_id: c.id, title, username: c.username ?? null },
    { onConflict: "user_id,tg_chat_id" },
  ).select("*").single();
  if (!chat) return;

  const { data: settings } = await db.from("bot_settings").select("*").eq("user_id", uid).maybeSingle();

  if (isOwner) {
    // Le propriétaire répond lui-même : on garde un exemple de style, on met l'IA en pause
    const { data: lastOwnerOrAi } = await db.from("messages").select("created_at").eq("chat_id", chat.id)
      .in("role", ["owner", "ai"]).order("created_at", { ascending: false }).limit(1).maybeSingle();
    let q = db.from("messages").select("text").eq("chat_id", chat.id).eq("role", "contact").order("created_at", { ascending: true });
    if (lastOwnerOrAi) q = q.gt("created_at", lastOwnerOrAi.created_at);
    const { data: before } = await q.limit(10);

    await db.from("messages").insert({ user_id: uid, chat_id: chat.id, tg_message_id: m.message_id, role: "owner", text });
    const resume = settings?.resume_minutes ?? 30;
    await db.from("chats").update({
      paused_until: new Date(now.getTime() + resume * 60_000).toISOString(),
      last_message_at: now.toISOString(),
      last_message_preview: text.slice(0, 120),
      unread: 0,
    }).eq("id", chat.id);
    // « generating » aussi : le worker vérifie l'annulation juste avant l'envoi (aucune réponse IA concurrente).
    await db.from("replies").update({ status: "cancelled", error: "Vous avez répondu vous-même" })
      .eq("chat_id", chat.id).in("status", ["scheduled", "generating", "draft"]);
    await db.from("events").insert({ user_id: uid, chat_id: chat.id, kind: "owner" });
    if (m.text && (before ?? []).length && !m.text.startsWith("/")) {
      await db.from("examples").insert({
        user_id: uid, chat_id: chat.id,
        contact_text: (before ?? []).map((b: any) => b.text).join("\n").slice(0, 1500),
        reply_text: m.text.slice(0, 1500),
      });
    }
    return;
  }

  // Message du contact
  if ((m.text ?? "").trim().toLowerCase().startsWith("/stopai")) {
    await db.from("messages").delete().eq("chat_id", chat.id);
    await db.from("examples").delete().eq("chat_id", chat.id);
    await db.from("replies").update({ status: "cancelled", error: "/stopai" }).eq("chat_id", chat.id).in("status", ["scheduled", "draft"]);
    await db.from("chats").update({ ai_stopped: true, last_message_preview: "/stopai", last_message_at: now.toISOString() }).eq("id", chat.id);
    if (bc.can_reply) {
      await tg("sendMessage", {
        business_connection_id: bc.id, chat_id: c.id,
        text: "C'est noté : l'assistant IA est désactivé pour cette discussion et sa mémoire a été effacée.",
      }).catch(() => {});
    }
    return;
  }

  await db.from("messages").insert({ user_id: uid, chat_id: chat.id, tg_message_id: m.message_id, role: "contact", text });
  // Provenance : seulement si le message contient la phrase pré-remplie d'un lien suivi (jamais devinée). Une fois pour toutes.
  if (!chat.acquisition_link_id && text) {
    const { data: acqLinks, error: acqErr } = await db.from("acquisition_links").select("id,prefill,active").eq("user_id", uid).eq("active", true).not("prefill", "is", null);
    if (acqErr) console.error("acquisition_links", acqErr.message);
    const acqId = matchAcquisition(text, (acqLinks ?? []) as AcqLink[]);
    if (acqId) await db.from("chats").update({ acquisition_link_id: acqId, acquisition_at: now.toISOString() }).eq("id", chat.id).is("acquisition_link_id", null);
  }
  await db.from("chats").update({
    last_message_at: now.toISOString(),
    last_message_preview: text.slice(0, 120),
    unread: (chat.unread ?? 0) + 1,
  }).eq("id", chat.id);
  await db.from("events").insert({ user_id: uid, chat_id: chat.id, kind: "received" });

  // « À examiner » (budget) + achat confirmé : la suspension est levée pour que livraison et support restent assurés.
  // Jamais pour « Pas payé », une suspension manuelle ou « ne plus contacter ». Nouveau budget à partir de maintenant.
  if (chat.ai_suspended && chat.ai_suspended_source === "budget" && budgetSuspensionLiftable(chat.ai_suspended_source, await hasConfirmedPurchase(chat.id), !!chat.do_not_contact)) {
    const { data: lifted } = await db.from("chats").update({ ai_suspended: false, ai_suspended_at: null, ai_suspended_reason: null, ai_suspended_source: null, resume_requested_at: null, ai_budget_reset_at: now.toISOString() })
      .eq("id", chat.id).eq("ai_suspended", true).eq("ai_suspended_source", "budget").select("id");
    if ((lifted ?? []).length) {
      chat.ai_suspended = false;
      await db.from("events").insert({ user_id: uid, chat_id: chat.id, kind: "ai_resumed_purchase" });
      if (bc.user_chat_id) {
        await tg("sendMessage", { chat_id: bc.user_chat_id, text: `✅ ${chat.title ?? "Un contact"} n'est plus « À examiner » : un achat confirmé existe. L'IA lui répond de nouveau (livraison et support).` }).catch(() => {});
      }
    }
  }
  if (chat.ai_suspended) {
    // « À examiner » (budget seulement) + demande explicite de tarif ou de produit : le worker décide s'il envoie UNE offre
    // exacte du catalogue (sans appel IA) ; il prévient alors lui-même le propriétaire. L'IA reste suspendue dans tous les cas.
    const offerAsked = chat.ai_suspended_source === "budget" && !chat.do_not_contact && !chat.ai_stopped && !!budgetOfferRequest(text);
    if (offerAsked) {
      // schedule_reply refuse les contacts suspendus (protection conservée) : insertion directe, une seule réponse
      // ouverte par discussion grâce à l'index unique replies_one_open (doublon → ignoré).
      const { error } = await db.from("replies").insert({ user_id: uid, chat_id: chat.id, due_at: new Date(now.getTime() + 2000).toISOString() });
      if (error && error.code !== "23505") console.error("budget offer reply", error.message);
      if (!error) kickWorker(2400);
    }
    // Le retour du contact ne réactive jamais l'IA. Une demande explicite de reprise est signalée une fois au propriétaire.
    if (!offerAsked && !chat.resume_requested_at && detectResumeRequest(text)) {
      await db.from("chats").update({ resume_requested_at: now.toISOString() }).eq("id", chat.id).is("resume_requested_at", null);
      await db.from("events").insert({ user_id: uid, chat_id: chat.id, kind: "resume_requested" });
      if (bc.user_chat_id) {
        await tg("sendMessage", {
          chat_id: bc.user_chat_id,
          text: `🔔 ${chat.title ?? "Un contact"} (${chat.ai_suspended_source === "budget" ? "« À examiner »" : "classé « Pas payé »"}) semble vouloir reprendre :\n« ${text.slice(0, 200)} »\n\nL'IA reste suspendue. Réponds-lui toi-même ou réactive l'IA depuis sa fiche.`,
        }).catch(() => {});
      }
    }
    return;
  }

  const mode = effectiveMode(chat, settings);
  if (mode !== "auto" && mode !== "validation") return;

  // V4 — anti-rebond : une seule réponse ouverte par discussion (index unique replies_one_open).
  // Chaque nouveau message repousse l'échéance de debounce_seconds tant que la génération n'a pas commencé ;
  // si elle a commencé, le worker détecte les nouveaux messages et recalcule sa réponse (aucun message perdu).
  const debounce = Math.min(30, Math.max(1, Number(settings?.debounce_seconds ?? 4)));
  let due = now.getTime() + debounce * 1000;
  if (chat.paused_until) due = Math.max(due, new Date(chat.paused_until).getTime());
  const { error } = await db.rpc("schedule_reply", { p_user: uid, p_chat: chat.id, p_due: new Date(due).toISOString() });
  if (error) { console.error("schedule_reply", error.message); return; }
  // Réveil du worker juste après l'échéance (le cron minute reste le filet de sécurité).
  if (due - now.getTime() <= 60_000) kickWorker(due - now.getTime() + 400);
}

function kickWorker(delayMs: number) {
  const job = (async () => {
    await new Promise((r) => setTimeout(r, delayMs));
    const secret = await cfg("cron_secret");
    if (!secret) return;
    await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/worker`, { method: "POST", headers: { "x-cron-secret": secret } })
      .then((r) => r.body?.cancel()).catch((e) => console.error("kickWorker", e));
  })();
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(job);
}

async function chatIdFor(connectionId: string, tgChatId: number): Promise<number | null> {
  const { data: bc } = await db.from("business_connections").select("telegram_user_id").eq("id", connectionId).maybeSingle();
  if (!bc) return null;
  const uid = await userByTelegramId(bc.telegram_user_id);
  if (!uid) return null;
  const { data: chat } = await db.from("chats").select("id").eq("user_id", uid).eq("tg_chat_id", tgChatId).maybeSingle();
  return chat?.id ?? null;
}

async function handleEdited(m: any) {
  const id = await chatIdFor(m.business_connection_id, m.chat.id);
  if (id) await db.from("messages").update({ text: msgText(m) }).eq("chat_id", id).eq("tg_message_id", m.message_id);
}

async function handleDeleted(d: any) {
  const id = await chatIdFor(d.business_connection_id, d.chat.id);
  if (id) await db.from("messages").delete().eq("chat_id", id).in("tg_message_id", d.message_ids ?? []);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("ok");
  const secret = await cfg("webhook_secret");
  if (!secret || req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== secret) {
    return new Response("forbidden", { status: 403 });
  }
  const u = await req.json().catch(() => null);
  if (!u) return new Response("ok");
  // Deux livraisons identiques d'une même mise à jour Telegram : traitée une seule fois.
  if (typeof u.update_id === "number") {
    const { error: dup } = await db.from("processed_updates").insert({ update_id: u.update_id });
    if (dup?.code === "23505") return new Response("ok");
  }
  try {
    // Paiements Telegram Stars (pré-validation, paiement confirmé, média payant acheté, remboursement).
    // Paiement confirmé : réponse immédiate à Telegram, enregistrement + livraison en arrière-plan
    // (un pack de 12 photos prend ~30 s ; Telegram ne doit pas couper la requête au milieu de la livraison).
    // La pré-validation reste synchrone : Telegram attend sa réponse dans les 10 s.
    const pm = u.message ?? u.business_message;
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (pm?.successful_payment && rt?.waitUntil) {
      rt.waitUntil(handleStarsUpdate(u).catch((e) => console.error("stars payment", e)));
      return new Response("ok");
    }
    if (await handleStarsUpdate(u)) return new Response("ok");
    await logPaymentDiagnostics(u);
    if (u.business_connection) await handleConnection(u.business_connection);
    else if (u.business_message) await handleBusinessMessage(u.business_message);
    else if (u.edited_business_message) await handleEdited(u.edited_business_message);
    else if (u.deleted_business_messages) await handleDeleted(u.deleted_business_messages);
    else if (u.callback_query) await handleCallback(u.callback_query);
    else if (u.message && u.message.chat?.type === "private") await handlePrivate(u.message);
  } catch (e) {
    console.error("webhook error", e);
  }
  return new Response("ok"); // toujours 200 pour éviter les renvois en boucle
});

/** Achat réellement confirmé pour ce contact : paiement confirmé, commande Stars payée ou vente saisie par le propriétaire.
 *  En cas d'erreur de lecture : false (la suspension reste, le propriétaire garde la main). */
async function hasConfirmedPurchase(chatId: number): Promise<boolean> {
  const [p, o, m] = await Promise.all([
    db.from("payments").select("id").eq("chat_id", chatId).eq("status", "confirmed").limit(1),
    db.from("star_orders").select("id").eq("chat_id", chatId).in("status", ["paid", "delivered", "delivery_failed"]).limit(1),
    db.from("crm_manual_sales").select("id").eq("chat_id", chatId).limit(1),
  ]);
  if (p.error || o.error || m.error) return false;
  return !!(p.data?.length || o.data?.length || m.data?.length);
}
