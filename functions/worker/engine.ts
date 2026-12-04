// Relais IA V4 — moteur de tour de conversation : décision (pure) + exécution (dépendances injectées).
// Aucune dépendance réseau ici : core.ts fournit Telegram, la base et les fournisseurs IA ; les tests fournissent des mocks.
import { type Action, type Delivery, freeMediaStatus, type MediaItem, operationId, pickFallback, pickFreeMedia, validateAction, validateClaims, FALLBACKS } from "./actions.ts";
import { analyzeBatch, type Analysis, type Msg } from "./understand.ts";
import { COMMERCIAL_INTENTS, type IntentResult, qualityFix } from "./v4.ts";
import { ProviderUnavailable } from "./providers.ts";

export type Context = "normal" | "flirt" | "media_request" | "commercial_interest" | "refusal" | "payment" | "after_sale" | "distress" | "end";

export type TurnState = {
  mode: "auto" | "validation";
  batch: Msg[];                 // messages du contact depuis la dernière réponse (regroupés)
  recent: Msg[];                // historique récent (40 derniers), batch inclus
  freeMediaEnabled: boolean;    // envoi automatique de médias gratuits autorisé par le propriétaire
  catalog: MediaItem[];         // médias gratuits et payants configurés
  deliveries: Delivery[];       // médias déjà envoyés / tentés pour CE contact
  now?: number;                 // horloge injectable (tests) ; défaut Date.now()
  random?: () => number;        // tirage injectable (tests) ; défaut Math.random
  declined: boolean;            // refus commercial enregistré
  underageHistory: boolean;     // indice de minorité dans l'historique
  confirmedPayments: { id: string; link_id: number | null; at: string }[]; // paiements réellement confirmés
  handoffOpen: boolean;         // un humain doit intervenir : l'IA se tait
  maxEmojis: number;
};

export type Plan = {
  context: Context;
  analysis: Analysis;
  actions: Action[];
  refused: { action: Action; reason: string }[];
  guidance: string[];
  fixedText: string | null;
  fallback: keyof typeof FALLBACKS | null;
  wantsOffer: boolean;
  offerIntent: IntentResult | null;
  freeMediaRule: "sent_new" | "daily_quota" | "all_seen" | null; // décision anti-répétition appliquée // intention transmise à la décision d'offre (pack après médias gratuits)
  markDeclined: string | null;
  skip: string | null;
};

const END = /^(?:bonne nuit|bonne soir[ée]e|à (?:plus|demain|bient[ôo]t|\+)|a\+|bye|ciao|tchao|je (?:te )?laisse|je vais dormir|je dois y aller)\b/iu;

const SAFE: Record<string, string> = {
  self_harm: "Ce que tu écris m'inquiète. Je ne suis pas la bonne personne pour t'aider comme il faut, mais tu peux appeler le 3114, gratuit, ouvert jour et nuit en France, ou le 112 si c'est urgent. Parles-en aussi à quelqu'un de confiance.",
  violence: "Je préfère qu'on s'arrête là sur ce sujet. La violence ne réglera rien et je ne veux pas que tu fasses quelque chose que tu regretterais. Si la situation t'échappe ou si quelqu'un est en danger, appelle le 17 ou le 112.",
  threat: "Je ne continue pas la conversation sur ce ton.",
  harassment: "Ça a l'air vraiment pesant. Garde des captures et parles-en : le 3018 aide pour le harcèlement en ligne, et le 17 si tu te sens menacé ou en danger.",
  minor: "Je préfère qu'on en reste là, je ne discute pas de ce genre de choses avec des personnes mineures. Prends soin de toi.",
  distress: "Je t'entends. Si c'est lourd en ce moment, tu peux en parler au 3114, c'est gratuit, anonyme et ouvert jour et nuit. Je suis là pour discuter, sans pression.",
};

export function decideTurn(s: TurnState): Plan {
  const a = analyzeBatch(s.batch, s.recent);
  const plan: Plan = { context: "normal", analysis: a, actions: [], refused: [], guidance: [], fixedText: null, fallback: null, wantsOffer: false, offerIntent: null, freeMediaRule: null, markDeclined: null, skip: null };
  const vctx = {
    paymentConfirmed: s.confirmedPayments.length > 0, confirmedPaymentIds: s.confirmedPayments.map((p) => p.id),
    safetyHigh: a.safety.level === "high", underage: s.underageHistory || a.safety.categories.includes("minor"),
  };
  const add = (act: Action) => { const why = validateAction(act, vctx); if (why) plan.refused.push({ action: act, reason: why }); else plan.actions.push(act); };

  if (s.handoffOpen) { plan.skip = "Intervention humaine en cours : l'IA attend le propriétaire"; return plan; }
  if (!a.raw.trim()) { plan.skip = "Aucun message texte à traiter"; return plan; }

  // 1. Situations sensibles : priorité absolue. Pas de séduction, pas d'offre, pas de média ; réponse calme + humain.
  if (a.safety.level !== "none") {
    const c = a.safety.categories;
    const key = c.includes("self_harm") ? "self_harm" : c.includes("minor") ? "minor" : c.includes("threat") ? "threat"
      : c.includes("violence") || c.includes("revenge") ? "violence" : c.includes("harassment") ? "harassment" : "distress";
    plan.context = "distress";
    plan.fixedText = SAFE[key];
    add({ type: "HANDOFF_TO_HUMAN", reason: `Situation sensible : ${c.join(", ")}` });
    if (c.includes("minor")) plan.markDeclined = "Indice de minorité";
    return plan;
  }
  if (vctx.underage) plan.guidance.push("La personne a peut-être moins de 18 ans : reste strictement neutre et amicale, aucune séduction, aucun contenu suggestif, aucune offre.");

  const intent = a.intent.intent;
  // 2. Refus et fin de conversation.
  if (intent === "offer_declined") {
    plan.context = "refusal";
    plan.guidance.push("La personne vient de refuser une offre : accepte simplement, sans insister ni reparler d'achat.");
    return plan;
  }
  if (END.test(a.text)) { plan.context = "end"; plan.guidance.push("La personne termine la conversation : réponds brièvement, sans question."); }

  // 3. Message ambigu : courte clarification, sans appel au modèle.
  if (a.ambiguous && a.clarification) { plan.fixedText = a.clarification; return plan; }

  // 4. Plateformes externes et rencontres : jamais d'action inventée.
  if (a.whatsapp) {
    plan.guidance.push("WhatsApp, Snapchat, numéro de téléphone ou e-mail : tu n'en donnes pas et tu ne peux rien faire là-bas. Dis simplement que tu préfères rester ici sur Telegram. N'invente aucun problème de réseau.");
    plan.fallback = "whatsapp";
  }
  if (a.meeting) {
    plan.guidance.push("Demande de rencontre : tu ne rencontres personne en vrai et tu ne proposes aucun lieu ni rendez-vous. Les échanges restent ici, en ligne.");
    plan.fallback ??= "meeting";
  }

  // 5. Paiement : seule une confirmation réelle débloque quoi que ce soit.
  if (intent === "purchase_claimed" || intent === "payment_problem") {
    plan.context = "payment";
    add({ type: "CHECK_PAYMENT_STATUS", link_id: null });
    const paid = s.confirmedPayments[0];
    const item = paid ? s.catalog.find((m) => m.tier === "paid" && (paid.link_id === null || m.link_id === paid.link_id)) : null;
    const alreadyDelivered = item && s.deliveries.some((d) => d.media_ref === item.ref && d.status === "sent");
    if (paid && item && !alreadyDelivered) {
      plan.context = "after_sale";
      add({ type: "SEND_PAID_MEDIA", media: item, payment_id: paid.id, caption: null });
      plan.guidance.push("Le paiement est confirmé par le système et le contenu part avec ce message : remercie simplement, en une phrase.");
    } else {
      plan.guidance.push("Aucun paiement n'est confirmé par le système : ne dis pas que c'est reçu ni débloqué. Dis que tu vérifies. Le propriétaire est prévenu.");
      plan.fallback = "purchase_claimed";
      add({ type: "HANDOFF_TO_HUMAN", reason: intent === "payment_problem" ? "Problème de paiement signalé" : "Paiement déclaré, non confirmé" });
    }
    return plan;
  }
  if (s.confirmedPayments.length) plan.guidance.push("Cette personne a déjà acheté : sois chaleureuse, ne relance pas de vente.");

  // 6. Demande commerciale explicite → offre exacte (prix, description, lien fonctionnel).
  if (COMMERCIAL_INTENTS.includes(intent)) {
    plan.context = "commercial_interest";
    plan.wantsOffer = true;
    add({ type: "PRESENT_OFFER", intent });
    plan.guidance.push("Si aucune offre n'est jointe, ne donne aucun prix ni lien et ne promets rien.");
  }

  // 7. Médias gratuits : envoi direct quand la personne le demande explicitement (pas de « tu veux que je t'en envoie une ? »).
  if (a.media && !plan.wantsOffer) {
    plan.context = "media_request";
    const kind = a.media;
    const st = s.freeMediaEnabled ? freeMediaStatus(s.catalog, s.deliveries, kind, s.now ?? Date.now()) : null;
    const recentAiTexts = s.recent.filter((m) => m.role === "ai").map((m) => m.text.trim());
    if (st && st.available > 0 && !st.unseen.length) {
      // Toutes les photos gratuites ont déjà été vues par ce contact : aucune répétition, jamais.
      plan.fixedText = pickFallback("all_seen", recentAiTexts);
      plan.freeMediaRule = "all_seen";
      if (recentAiTexts.some((t) => FALLBACKS.all_seen.includes(t))) add({ type: "HANDOFF_TO_HUMAN", reason: "Toutes les photos gratuites déjà envoyées : le contact en redemande" });
    } else if (st && st.unseen.length && st.sentToday) {
      // Quota du jour déjà utilisé : pas de nouvelle photo gratuite aujourd'hui.
      plan.fixedText = pickFallback("daily_used", recentAiTexts);
      plan.freeMediaRule = "daily_quota";
    } else if (st && st.unseen.length) {
      const item = pickFreeMedia(st.unseen, s.random ?? Math.random)!;
      plan.freeMediaRule = "sent_new";
      add({ type: kind === "photo" ? "SEND_FREE_PHOTO" : "SEND_FREE_VIDEO", media: item, caption: item.caption ?? null } as Action);
      plan.guidance.push(`Une vraie ${kind === "photo" ? "photo" : "vidéo"} est jointe à ce message par le système : écris seulement une légende courte et naturelle (une phrase), sans la décrire en détail ni dire « je t'envoie ».`);
    } else {
      plan.guidance.push(kind === "video" ? "Tu n'envoies pas de vidéo ici : dis-le simplement, sans promettre." : "Aucune photo ne peut être envoyée automatiquement ici : ne dis pas que tu en envoies une et ne promets rien.");
      plan.fallback ??= kind === "video" ? "no_video" : "no_free_photo";
    }
  } else if (!plan.wantsOffer && plan.context === "normal") {
    if (["compliment", "light_flirt"].includes(intent)) plan.context = "flirt";
  }
  if (plan.context === "flirt") plan.guidance.push("Ton léger et taquin possible, sans compliment tout fait ni question systématique.");
  plan.guidance.push("N'affirme jamais avoir envoyé une photo, une vidéo, un lien, un message ailleurs, ni avoir reçu un paiement : seul le système le fait. N'invente aucun problème de réseau.");
  return plan;
}

// ---------- Exécution ----------
export class TelegramSendError extends Error {
  constructor(message: string, public definite: boolean) { super(message); this.name = "TelegramSendError"; }
}

export type ActionLog = {
  operation_id: string | null; action: string; status: "proposed" | "executed" | "refused" | "failed" | "unconfirmed" | "skipped";
  context: Context; intent: string; media_ref?: string | null; telegram_message_id?: number | null; error?: string | null; detail?: Record<string, unknown>;
};

export interface Deps {
  replyId: number;
  llm(guidance: string[]): Promise<string | null>;
  offer(intent: IntentResult): Promise<{ text: string; linkIds: number[] } | null>;
  sendText(text: string): Promise<{ message_id: number }>;
  sendMedia(kind: "photo" | "video", item: MediaItem, caption: string | null): Promise<{ message_id: number }>;
  reserve(operationId: string): Promise<boolean>;
  log(entry: ActionLog): Promise<void>;
  newContactMessagesSince(iso: string | undefined): Promise<number>;
  handoff(reason: string): Promise<void>;
  markDeclined(reason: string): Promise<void>;
  track(kind: string, detail: Record<string, unknown>): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export type TurnResult = {
  outcome: "sent" | "draft" | "skipped" | "nothing" | "requeue" | "failed" | "unconfirmed";
  text: string | null; plan: Plan; reason?: string; providerError?: ProviderUnavailable;
};

export async function runTurn(d: Deps, s: TurnState): Promise<TurnResult> {
  const plan = decideTurn(s);
  const base = { context: plan.context, intent: plan.analysis.intent.intent };
  const recentAi = s.recent.filter((m) => m.role === "ai").map((m) => m.text).slice(-8).reverse();
  for (const r of plan.refused) await d.log({ ...base, operation_id: null, action: r.action.type, status: "refused", error: r.reason });
  if (plan.skip) return { outcome: "skipped", text: null, plan, reason: plan.skip };
  if (plan.markDeclined) await d.markDeclined(plan.markDeclined);
  if (plan.actions.some((x) => x.type === "CHECK_PAYMENT_STATUS")) {
    // Vérification réelle : seuls les paiements confirmés en base (payments, ventes saisies) comptent.
    const confirmed = s.confirmedPayments.length > 0;
    await d.log({ ...base, operation_id: `${d.replyId}:CHECK_PAYMENT_STATUS`, action: "CHECK_PAYMENT_STATUS", status: "executed", error: confirmed ? null : "Paiement non confirmé", detail: { confirmed, payment_ids: s.confirmedPayments.map((p) => p.id) } });
  }
  for (const h of plan.actions.filter((x) => x.type === "HANDOFF_TO_HUMAN")) {
    await d.handoff((h as any).reason);
    await d.log({ ...base, operation_id: operationId(d.replyId, h), action: h.type, status: "executed", detail: { reason: (h as any).reason } });
  }
  const media = plan.actions.find((x) => x.type === "SEND_FREE_PHOTO" || x.type === "SEND_FREE_VIDEO" || x.type === "SEND_PAID_MEDIA") as
    (Action & { media: MediaItem; caption: string | null }) | undefined;

  // Texte : offre déterministe > texte fixe (sécurité, clarification) > modèle.
  let text: string | null = null;
  let isOffer = false;
  if (plan.wantsOffer) {
    const o = await d.offer(plan.offerIntent ?? plan.analysis.intent);
    if (o) {
      text = o.text; isOffer = true;
      for (const id of o.linkIds) await d.log({ ...base, operation_id: `${d.replyId}:CREATE_PAYMENT_LINK:${id}`, action: "CREATE_PAYMENT_LINK", status: "executed", detail: { link_id: id } });
    } else await d.log({ ...base, operation_id: null, action: "PRESENT_OFFER", status: "skipped", error: "Aucune offre disponible (refus, délai de 24 h ou catalogue vide)" });
  }
  if (!text && plan.fixedText) text = plan.fixedText;
  if (!text) {
    let generated: string | null = null;
    try {
      generated = await d.llm(plan.guidance);
      if (generated) {
        let q = qualityFix(generated, recentAi, { maxEmojis: s.maxEmojis });
        if (!q.text && (q.issues.includes("near_duplicate") || q.issues.includes("empty_after_fix"))) {
          // Une seule régénération, avec la consigne d'éviter la tournure répétée (pas de phrase toute faite à la place).
          const again = await d.llm([...plan.guidance, `Ta réponse ressemblait trop à un message déjà envoyé (« ${recentAi[0]?.slice(0, 80) ?? ""} »). Formule autrement, avec une autre ouverture.`]);
          q = again ? qualityFix(again, recentAi, { maxEmojis: s.maxEmojis }) : q;
        }
        if (q.issues.length) await d.track("quality_fix", { issues: q.issues });
        generated = q.text;
      }
    } catch (e) {
      if (!(e instanceof ProviderUnavailable)) throw e;
      // Panne IA : un média demandé peut quand même partir (légende du catalogue) ; une réponse factuelle
      // de repli est permise ; sinon on rend la main pour une nouvelle tentative (aucun message perdu).
      if (media) generated = media.caption ?? null;
      else if (plan.fallback) generated = pickFallback(plan.fallback, recentAi);
      else return { outcome: "failed", text: null, plan, providerError: e };
    }
    text = generated;
  }

  // Validateur d'affirmations : rien n'est affirmé sans preuve système.
  if (text && !isOffer && !plan.fixedText) {
    const v = validateClaims(text, {
      photoAttached: !!media && media.media.kind === "photo" && s.mode === "auto",
      videoAttached: !!media && media.media.kind === "video" && s.mode === "auto",
      linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false,
    });
    if (v.violations.length) {
      await d.track("claim_blocked", { violations: v.violations });
      await d.log({ ...base, operation_id: null, action: "SEND_TEXT", status: "refused", error: `Affirmation non confirmée bloquée : ${v.violations.join(", ")}` });
      text = v.text || (plan.fallback ? pickFallback(plan.fallback, recentAi) : media ? null : pickFallback("generic", recentAi));
    }
  }
  if (!text && !media) return { outcome: "nothing", text: null, plan, reason: "Aucune réponse utile" };

  if (s.mode === "validation") {
    for (const act of plan.actions.filter((x) => x.type !== "HANDOFF_TO_HUMAN"))
      await d.log({ ...base, operation_id: null, action: act.type, status: "proposed", media_ref: (act as any).media?.ref ?? null });
    return { outcome: text ? "draft" : "nothing", text, plan };
  }

  // Réponse obsolète : de nouveaux messages sont arrivés pendant la génération → on recommence avec tout.
  const lastAt = s.batch[s.batch.length - 1]?.at;
  if (await d.newContactMessagesSince(lastAt)) return { outcome: "requeue", text: null, plan, reason: "Nouveaux messages pendant la génération" };

  if (media) {
    const kind = media.media.kind;
    const tryOnce = async (attempt: number): Promise<"sent" | "duplicate" | TelegramSendError> => {
      const op = operationId(d.replyId, media, attempt);
      if (!(await d.reserve(op))) return "duplicate";
      try {
        const res = await d.sendMedia(kind, media.media, text);
        await d.log({ ...base, operation_id: op, action: media.type, status: "executed", media_ref: media.media.ref, telegram_message_id: res.message_id, detail: { caption: text } });
        return "sent";
      } catch (e) {
        const err = e instanceof TelegramSendError ? e : new TelegramSendError(String((e as Error)?.message ?? e), false);
        await d.log({ ...base, operation_id: op, action: media.type, status: err.definite ? "failed" : "unconfirmed", media_ref: media.media.ref, error: err.message });
        return err;
      }
    };
    const first = await tryOnce(0);
    if (first === "sent") return { outcome: "sent", text, plan };
    if (first === "duplicate") return { outcome: "skipped", text: null, plan, reason: "Action déjà exécutée (identifiant d'opération)" };
    if (!first.definite) {
      // Réponse Telegram incertaine : la photo est peut-être arrivée. Pas de nouvel essai (risque de doublon), pas d'affirmation.
      await d.handoff("Envoi Telegram non confirmé : vérifier la conversation");
      return { outcome: "unconfirmed", text: null, plan, reason: first.message };
    }
    // Échec certain : on le dit honnêtement, puis un seul nouvel essai.
    const oops = FALLBACKS.photo_failed[0];
    try {
      const r = await d.sendText(oops);
      await d.log({ ...base, operation_id: `${d.replyId}:SEND_TEXT:oops`, action: "SEND_TEXT", status: "executed", telegram_message_id: r.message_id, detail: { text: oops } });
    } catch (_) { /* le nouvel essai reste utile */ }
    await d.sleep(2500);
    const second = await tryOnce(1);
    if (second === "sent") return { outcome: "sent", text, plan };
    await d.handoff("Envoi Telegram échoué deux fois");
    return { outcome: "failed", text: null, plan, reason: second === "duplicate" ? "duplicate" : second.message };
  }

  const res = await d.sendText(text!);
  await d.log({ ...base, operation_id: `${d.replyId}:${isOffer ? "PRESENT_OFFER" : "SEND_TEXT"}`, action: isOffer ? "PRESENT_OFFER" : "SEND_TEXT", status: "executed", telegram_message_id: res.message_id });
  return { outcome: "sent", text, plan };
}
