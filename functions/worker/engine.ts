// Relais IA V4 — moteur de tour de conversation : décision (pure) + exécution (dépendances injectées).
// Aucune dépendance réseau ici : core.ts fournit Telegram, la base et les fournisseurs IA ; les tests fournissent des mocks.
import { exclusiveAcceptance } from "./exclusive_context.ts";
import { isLinkOffer, LINK_FOLLOWUP, linkFollowUp } from "./link_followup.ts";
import { type Action, type Delivery, freeMediaStatus, identityTopic, type MediaItem, mentionsCall, operationId, pickFallback, pickFreeMedia, stripPaidTease, validateAction, validateClaims, voiceClaim, voiceTalk, FALLBACKS } from "./actions.ts";
import { analyzeBatch, type Analysis, isIdentityQuestion, type Msg } from "./understand.ts";
import { COMMERCIAL_INTENTS, type IntentResult, qualityFix } from "./v4.ts";
import { ProviderUnavailable } from "./providers.ts";
import { type CommercialState, detectRefusal, isAckOnly, nextStatus, offerAllowed, type Refusal, refusalAck } from "./commercial.ts";
import { classifyNoPay } from "./nopay.ts";
import { appendSoftOffer, type BudgetVerdict, ContactBudgetReached, interestCap, mentionsPaidContent, type Qualification, qualifyCommercial, softOfferLine, turnShowsEngagement, turnShowsInterest } from "./profit.ts";
import { reactionNeedsNoReply, stripUnpromptedClosing, trimSystematicQuestion } from "./reaction.ts";
import { chooseStarOffer, offerSellable, offerText, type PresentResult, type StarOffer } from "./stars.ts";
import { catalogGuidance, type OfferLink, sellableFacts } from "./offer_truth.ts";
import { conversationFacts, type Facts, finalCheck, matchSpec, SPEC_LABEL, stripInternalNotes } from "./truth.ts";
import type { PhotoSpec } from "./understand.ts";
import { isAbort, TelegramSendError } from "./send_state.ts";
import { budgetClosingEligibility, pickBudgetClosing } from "./budget_closing.ts";
// Réponses qui ne sont jamais une acceptation commerciale, même après une évocation des contenus exclusifs.
const COMMERCIAL_REFUSAL_INTENTS: string[] = ["offer_declined", "objection", "stop_request", "complaint", "payment_problem", "purchase_claimed"];
export { TelegramSendError } from "./send_state.ts";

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
  commercial?: CommercialState;  // statut client, refus commerciaux, demande d'arrêt (persistés en base)
  offerPending?: boolean;        // une offre a été présentée récemment (24 h) et n'est pas réglée
  lastOfferId?: number | null;   // dernière offre Stars présentée (pour « trop cher » / « non merci »)
  starsEnabled?: boolean;        // ventes en Telegram Stars activées par le propriétaire
  starOffers?: StarOffer[];      // offres Stars configurées (prix fixés dans le tableau de bord)
  termsLine?: string | null;     // rappel des conditions affiché avant l'achat
  budget?: BudgetVerdict | null; // budget IA par contact (calculé avant le tour, sans appel IA)
  softOffer?: boolean;           // évocation unique des contenus payants autorisée (réglage + historique du contact)
  proactiveOffer?: boolean;      // offre Stars proposée d'elle-même, une fois (réglage du propriétaire + historique du contact)
  offerLinks?: OfferLink[];      // offres actives (titre, prix) : seules propositions qui existent réellement
};

export type StatusEvent = Parameters<typeof nextStatus>[1];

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
  freeMediaRule: "sent_new" | "daily_quota" | "all_seen" | "spec_unavailable" | null; // décision anti-répétition appliquée // intention transmise à la décision d'offre (pack après médias gratuits)
  markDeclined: string | null;
  skip: string | null;
  refusal: Refusal;                 // refus commercial détecté dans ce lot
  statusEvent: StatusEvent | null;  // changement de statut client à enregistrer
  starsOffer: StarOffer | null;     // offre Stars à présenter (demande explicite uniquement)
  avoidedReason: string | null;     // pourquoi aucun appel IA n'est nécessaire
  facts: Facts | null;              // ce qui a réellement été envoyé / demandé / signalé dans la discussion
  photoTalk: boolean;               // la discussion porte sur une photo : « voilà », « tiens » sont des annonces
  voiceTalk: boolean;               // la discussion porte sur un vocal (aucun vocal ne part jamais)
  honestNotSent: boolean;           // le contact n'a rien reçu et rien n'est parti : on le reconnaît
  suspend: { kind: string; reason: string } | null; // V6 Pas paye : refus commercial explicite, IA suspendue, aucun envoi
  qualification: Qualification;    // état commercial lu dans ce lot (intérêt, prix, hésitation, neutre, refus…)
  softOffer: boolean;              // l'assistante peut évoquer une fois les contenus payants (sans prix ni lien)
  proactiveStars: StarOffer | null; // offre Stars présentée après la réponse, sans demande (une fois, réglage du propriétaire)
  proactiveLink: boolean;           // ventes Stars coupées : le lien Dropp est proposé à la place, aux mêmes conditions
};

const PARIS_HM = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", minute: "2-digit" });
function specUnavailable(unmet: PhotoSpec[], recentAi: string[]): string {
  const label = SPEC_LABEL[unmet[0]] ?? "de ce genre";
  const opts = [`Je n'ai pas de photo ${label} à t'envoyer pour l'instant, désolée.`, `Pas de photo ${label} de dispo pour l'instant.`, `Là je n'ai rien ${label} à te montrer, désolée.`, `Comme je te disais, je n'en ai pas ${label} pour l'instant.`];
  return opts.find((o) => !recentAi.some((x) => x.includes(o))) ?? opts[opts.length - 1];
}

const END = /^(?:bonne nuit|bonne soir[ée]e|à (?:plus|demain|bient[ôo]t|\+)|a\+|bye|ciao|tchao|je (?:te )?laisse|je vais dormir|je dois y aller)\b/iu;

const SAFE: Record<string, string> = {
  self_harm: "Ce que tu écris m'inquiète. Je ne suis pas la bonne personne pour t'aider comme il faut, mais tu peux appeler le 3114, gratuit, ouvert jour et nuit en France, ou le 112 si c'est urgent. Parles-en aussi à quelqu'un de confiance.",
  violence: "Je préfère qu'on s'arrête là sur ce sujet. La violence ne réglera rien et je ne veux pas que tu fasses quelque chose que tu regretterais. Si la situation t'échappe ou si quelqu'un est en danger, appelle le 17 ou le 112.",
  threat: "Je ne continue pas la conversation sur ce ton.",
  harassment: "Ça a l'air vraiment pesant. Garde des captures et parles-en : le 3018 aide pour le harcèlement en ligne, et le 17 si tu te sens menacé ou en danger.",
  minor: "Je préfère qu'on en reste là, je ne discute pas de ce genre de choses avec des personnes mineures. Prends soin de toi.",
  distress: "Je t'entends. Si c'est lourd en ce moment, tu peux en parler au 3114, c'est gratuit, anonyme et ouvert jour et nuit. Je suis là pour discuter, sans pression.",
};

/** Produits et prix réellement en vente pour ce tour (offres actives, Stars si activées, médias payants). */
export function sellableOf(s: TurnState) {
  return sellableFacts(s.offerLinks ?? [], s.catalog, s.starsEnabled ? (s.starOffers ?? []).filter((o) => o.active) : []);
}

/** Intentions d'une discussion ordinaire, seules compatibles avec l'évocation unique des contenus payants. */
const SOFT_OFFER_INTENTS = ["small_talk", "compliment", "humor", "light_flirt"];

/** Message d'Elyna qui parle de photos ou de contenus (« j'ai d'autres photos », « tu veux voir la suite ? »). */
export const PHOTO_TOPIC = /(?<!\p{L})(?:photos?|selfies?|images?|pics?|aper[çc]us?|clich[ée]s?|contenus?|la suite)(?!\p{L})/u;
/** Elyna propose une photo : sujet photo + question ou invitation (« tu veux… », « si t'es curieux »). */
export function proposesPhoto(aiText: string): boolean {
  const t = String(aiText ?? "").replace(/[’`]/g, "'").toLowerCase();
  if (!PHOTO_TOPIC.test(t) || /^\[(?:photo|aperçu)/u.test(t.trim())) return false;
  // Une vraie proposition (« tu veux voir… ? », « si t'es curieux », « je peux te montrer »), sur la photo elle-même :
  // dans la même phrase ou juste avant (« Tu es curieux de voir la suite ? J'ai d'autres photos… »).
  // « Tu as vu ma photo ? » ou « Elle te plaît ? Tu joues à quel poste ? » ne sont pas des propositions.
  const WANT = /(?<!\p{L})(?:veux|voudrais|aimerais|envie|curieux|curieuse|int[ée]ress\p{L}*|voir|d[ée]couvrir|montre|montrer|envoie|envoyer)(?!\p{L})/u;
  const CUE = /\?|(?<!\p{L})(?:si (?:tu veux|t'es|tu es) curieux|je peux te (?:montrer|faire voir)|si (?:ça|ca) te dit|si tu (?:en )?as envie)(?!\p{L})/u;
  const parts = t.split(/(?<=[.!?])\s+|\n+/);
  return parts.some((p, i) => WANT.test(p) && CUE.test(p) && (PHOTO_TOPIC.test(p) || PHOTO_TOPIC.test(parts[i + 1] ?? "")));
}
/** Réponse courte qui accepte une proposition (« ha oui sans aucun problème », « vas-y envoie »), sans refus. */
export function acceptsProposal(texts: string[]): boolean {
  const t = texts.join(" ").replace(/[’`]/g, "'").toLowerCase().replace(/\s+/g, " ").trim();
  if (!t || t.length > 80) return false;
  if (/^(?:non|nan|nope|bof|pas (?:maintenant|envie|int[ée]ress)|plus tard)(?!\p{L})|(?<!\p{L})(?:pas (?:maintenant|envie|int[ée]ress\p{L}*|pour (?:moi|l'instant))|non merci|sans fa[çc]on)(?!\p{L})/u.test(t)) return false;
  return /^(?:(?:oh|ah|ha|hm+|bah|alors|bon) )?(?:oui|ouais|ouep|yes|yep|ok(?:ay)?|d'accord|dac|vas[- ]?y|envoie|envoi|montre|carr[ée]ment|grave|avec (?:grand )?plaisir|je veux bien|volontiers|go|bien s[uû]r|sans (?:aucun )?probl[eè]mes?|pourquoi pas|je suis (?:tr[eè]s )?curieux|curieux)(?!\p{L})/u.test(t)
    || /(?<!\p{L})(?:envoie|envoi|montre)(?:[- ](?:la|les|moi|[çc]a))?(?!\p{L})/u.test(t);
}

export function decideTurn(s: TurnState): Plan {
  const a = analyzeBatch(s.batch, s.recent);
  const plan: Plan = { context: "normal", analysis: a, actions: [], refused: [], guidance: [], fixedText: null, fallback: null, wantsOffer: false, offerIntent: null, freeMediaRule: null, markDeclined: null, skip: null, refusal: null, statusEvent: null, starsOffer: null, avoidedReason: null, facts: null, photoTalk: false, voiceTalk: false, honestNotSent: false, suspend: null, qualification: "neutral", softOffer: false, proactiveStars: null, proactiveLink: false };
  const vctx = {
    paymentConfirmed: s.confirmedPayments.length > 0, confirmedPaymentIds: s.confirmedPayments.map((p) => p.id),
    safetyHigh: a.safety.level === "high", underage: s.underageHistory || a.safety.categories.includes("minor"),
  };
  // Offre la moins chère encore permise (jamais une offre refusée) ; null si le réglage ou la situation l'interdit.
  // Ventes Stars coupées : « link » = le lien Dropp (prix réel du catalogue) est proposé à la place, aux mêmes conditions.
  const proactiveStar = (): StarOffer | "link" | null => {
    if (!s.proactiveOffer || s.offerPending || s.handoffOpen) return null;
    if (!s.starsEnabled) {
      const hasLink = (s.offerLinks ?? []).some((l) => !!l.price_label);
      return hasLink && !validateAction({ type: "PRESENT_OFFER", intent: "exclusive_question" }, vctx) ? "link" : null;
    }
    const cs0 = s.commercial ?? { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] };
    const star = chooseStarOffer((s.starOffers ?? []).filter((o) => !offerSellable(o) && offerAllowed(cs0, true, o.id).ok), "");
    return star && !validateAction({ type: "PRESENT_STARS_OFFER", offer_id: star.id }, vctx) ? star : null;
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

  const cs: CommercialState = s.commercial ?? { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] };
  // « Oui », « je veux les voir », « comment payer » juste après une évocation des contenus EXCLUSIFS : demande commerciale
  // (offre exacte du catalogue, sans appel IA). Jamais après un refus, une demande d'arrêt, une offre en cours ou un doute d'âge.
  const lastOutX = [...s.recent].reverse().find((m) => m.role !== "contact");
  const exclusiveAccept = exclusiveAcceptance({
    lastOutRole: lastOutX?.role ?? null, lastOutText: lastOutX?.text ?? null, batch: s.batch.filter((m) => m.role === "contact").map((m) => m.text),
    optout: cs.optout, doNotContact: cs.doNotContact, declined: !!s.declined, offerPending: !!s.offerPending, underage: vctx.underage,
  }) && !COMMERCIAL_REFUSAL_INTENTS.includes(a.intent.intent);
  if (exclusiveAccept && !["price_question", "purchase_intent", "exclusive_question"].includes(a.intent.intent)) a.intent = { ...a.intent, intent: "exclusive_question", confidence: Math.max(a.intent.confidence, 0.9) }; // le contexte la rend sûre (seuil de 0,75 des liens Dropp)
  const intent = a.intent.intent;
  const recentAiTexts0 = s.recent.filter((m) => m.role === "ai").map((m) => m.text.trim());
  plan.qualification = qualifyCommercial(a.raw, { intent, status: cs.status, offerPending: !!s.offerPending, confirmedPurchase: s.confirmedPayments.length > 0, doNotContact: cs.doNotContact });

  // 2. Demande d'arrêt déjà enregistrée : un simple « ok / merci » n'appelle aucune réponse (aucun appel IA).
  if (cs.doNotContact && isAckOnly(a.raw)) {
    plan.skip = "Le contact a demandé à ne plus être contacté : simple accusé de lecture, aucune réponse";
    plan.avoidedReason = "do_not_contact_ack";
    return plan;
  }

  // 3 a. V6 « Pas payé » : refus d'acheter clair et contextualisé → l'IA se tait pour ce contact.
  // Aucune réponse (même de courtoisie), aucune offre, aucune relance ; le propriétaire reprend la main.
  // Une demande de ne plus être contacté garde sa propre règle (étape suivante).
  const np = classifyNoPay(a.raw, { offerPending: !!s.offerPending });
  const dncFirst = detectRefusal(a.raw, !!s.offerPending)?.scope === "all" || intent === "stop_request";
  if (np.suspend && !dncFirst) {
    plan.context = "refusal";
    plan.refusal = { scope: "commercial", kind: `not_paid:${np.kind}` };
    plan.suspend = { kind: np.kind ?? "refusal", reason: np.reason };
    add({ type: "RECORD_REFUSAL", scope: "commercial", kind: `not_paid:${np.kind}`, offer_id: s.lastOfferId ?? null });
    plan.avoidedReason = "not_paid_suspended";
    return plan;
  }

  // 3. Refus : enregistré, jamais discuté. Réponse courte déterministe si le message n'est qu'un refus.
  const refusal: Refusal = detectRefusal(a.raw, !!s.offerPending)
    ?? (intent === "stop_request" ? { scope: "all", kind: "do_not_contact" }
      : intent === "offer_declined" && s.offerPending ? { scope: "offer", kind: "declined" } : null);
  if (refusal) {
    plan.context = refusal.scope === "all" ? "end" : "refusal";
    plan.refusal = refusal;
    plan.statusEvent = refusal.scope === "all" ? "do_not_contact" : refusal.scope === "commercial" ? "commercial_optout" : "offer_declined";
    add({ type: "RECORD_REFUSAL", scope: refusal.scope, kind: refusal.kind, offer_id: refusal.scope === "offer" ? (s.lastOfferId ?? null) : null });
    const onlyRefusal = refusal.scope === "all" || a.raw.replace(/\s+/g, " ").trim().length <= 90;
    if (onlyRefusal) {
      plan.fixedText = refusalAck(refusal.scope, recentAiTexts0);
      plan.avoidedReason = "refusal_ack";
    } else {
      plan.guidance.push("La personne a refusé une offre : accepte-le simplement, sans insister, sans reparler d'achat, de prix ni de contenu payant. Réponds seulement au reste de son message.");
    }
    return plan;
  }

  // 3 bis. Simple réaction (« 🥰 », « ok merci », « avec plaisir ») à un message d'Elyna sans question : une personne réelle
  // ne répond pas à chaque emoji. Aucune réponse, aucun appel IA (13 % des appels NoTrack en production, dont les boucles
  // d'au revoir). Si l'évocation unique des contenus payants est due, elle part seule, en texte fixe, sans appel IA.
  const lastOut0 = [...s.recent].reverse().find((m) => m.role !== "contact");
  // Juste après les liens Dropp : « oui », « ok envoie », « combien ? », « comment ? » parlent de l'offre. Phrase fixe qui y ramène,
  // jamais une photo gratuite à la place. Demande explicite d'une photo ou d'achat, achat déclaré, refus : parcours habituels.
  const afterLinks = lastOut0?.role === "ai" && isLinkOffer(lastOut0.text);
  // « ok merci » après les liens n'est pas une demande de photo : seule une demande explicite en est une.
  if (afterLinks && intent !== "photo_request") a.media = null;
  if (afterLinks && !vctx.underage && !cs.optout && !cs.doNotContact && !s.declined && !s.confirmedPayments.length
    && !COMMERCIAL_REFUSAL_INTENTS.includes(intent) && intent !== "photo_request" && intent !== "purchase_intent" && !isIdentityQuestion(a.raw)) {
    const f = linkFollowUp(s.batch.filter((m) => m.role === "contact").map((m) => m.text));
    if (f) {
      plan.context = "commercial_interest";
      plan.fixedText = LINK_FOLLOWUP[f];
      plan.avoidedReason = "link_followup";
      return plan;
    }
  }
  // « Oui / vas-y envoie » juste après une proposition de photo d'Elyna : c'est une demande de photo (traitée sans appel IA :
  // preview autorisée, sinon réponse honnête ou offre), jamais une simple réaction ni du bavardage.
  const photoAccept = !exclusiveAccept && !afterLinks && !!lastOut0 && lastOut0.role === "ai" && proposesPhoto(lastOut0.text)
    && acceptsProposal(s.batch.filter((m) => m.role === "contact").map((m) => m.text));
  const noReply = photoAccept || exclusiveAccept ? null : reactionNeedsNoReply(s.batch.filter((m) => m.role === "contact").map((m) => m.text), lastOut0, { offerPending: !!s.offerPending });
  if (noReply) {
    // Jamais après un au revoir : relancer une vente sur un « bonne nuit » serait insistant.
    const softOk = noReply === "reaction_only" && s.softOffer && !vctx.underage && !cs.optout && !cs.doNotContact && !s.declined && !s.confirmedPayments.length
      && ["neutral", "hesitant"].includes(plan.qualification);
    const line = softOk ? softOfferLine(sellableOf(s).kinds, recentAiTexts0) : null;
    // Offre proposée d'elle-même : la phrase d'évocation sert d'introduction, l'offre exacte suit (aucun appel IA).
    const pro = softOk || (noReply === "reaction_only" && !vctx.underage && !cs.optout && !cs.doNotContact && !s.declined && !s.confirmedPayments.length
      && ["neutral", "hesitant"].includes(plan.qualification)) ? proactiveStar() : null;
    if (pro) {
      if (pro === "link") plan.proactiveLink = true; else plan.proactiveStars = pro;
      plan.softOffer = true; plan.avoidedReason = "proactive_offer";
      plan.fixedText = softOfferLine(sellableOf(s).kinds, recentAiTexts0) ?? "Au fait, j'ai aussi des photos exclusives 🤭";
      return plan;
    }
    if (line) { plan.softOffer = true; plan.fixedText = line; plan.avoidedReason = "soft_offer_fixed"; return plan; }
    plan.skip = noReply === "closing_courtesy"
      ? "Politesse après un au revoir d'Elyna : la conversation est close, aucune réponse nécessaire"
      : "Simple réaction à un message sans question : aucune réponse nécessaire";
    plan.avoidedReason = noReply;
    return plan;
  }

  // 3 ter. Question directe sur l'identité : réponse transparente (créatrice virtuelle aidée par une IA), jamais « je suis réelle ».
  if (isIdentityQuestion(a.raw)) {
    plan.fallback = "identity";
    if (a.raw.replace(/\s+/g, " ").trim().length <= 90) {
      plan.fixedText = pickFallback("identity", recentAiTexts0);
      plan.avoidedReason = "identity_answer";
      return plan;
    }
    plan.guidance.push("La personne demande si tu es une IA ou une vraie personne : réponds honnêtement que tu es une créatrice virtuelle et qu'une IA t'aide à répondre, puis réponds au reste de son message. Ne prétends jamais être une personne réelle.");
  }
  if (END.test(a.text)) { plan.context = "end"; plan.guidance.push("La personne termine la conversation : réponds brièvement, sans question."); }

  // 3 bis. Vérité de la conversation : ce qui est réellement parti, ce qui a été demandé et jamais envoyé, « je n'ai rien reçu ».
  const facts = conversationFacts(s.recent);
  plan.facts = facts;
  const paymentTopic = intent === "purchase_claimed" || intent === "payment_problem" || s.confirmedPayments.length > 0;
  // « de devant », « dans le miroir » juste après une demande non satisfaite : c'est la précision de cette demande.
  const pendingFollowUp = (a.followUp || a.photoSpec.length > 0) && !!facts.pendingRequest;
  plan.photoTalk = a.media === "photo" || a.notReceived || pendingFollowUp || facts.falseClaims > 0 || !!facts.pendingRequest
    // Elyna vient de parler de photos : « voici la suite », « tiens » désignent alors un envoi (production : « Voici la suite 😊 »
    // est parti sans aucune photo après « j'ai d'autres photos… »).
    || photoAccept || (!!lastOut0 && lastOut0.role === "ai" && PHOTO_TOPIC.test(lastOut0.text.toLowerCase()));
  // Vocal demandé, ou annoncé à tort juste avant : le modèle est prévenu qu'il ne peut pas en envoyer.
  const voiceLie = s.recent.slice(-6).some((m) => m.role === "ai" && voiceClaim(m.text, false));
  plan.voiceTalk = voiceTalk(s.batch.map((m) => m.text)) || voiceLie;
  if (plan.voiceTalk) plan.guidance.push(`FAIT SYSTÈME : tu ne peux envoyer AUCUN message vocal ni audio ici, seulement du texte${voiceLie ? " (un de tes messages précédents en annonçait un : il n'est jamais parti)" : ""}. Ne dis jamais que tu envoies, enregistres ou as envoyé un vocal ; si on t'en demande un, dis simplement que tu restes à l'écrit.`);
  if (facts.falseClaims > 0) {
    plan.guidance.push(`FAIT SYSTÈME : ${facts.falseClaims} de tes messages précédents annonçaient ou promettaient une photo (« voilà », « je te la renvoie »…), mais AUCUNE photo n'est partie. Ne dis jamais qu'une photo est partie ou a été reçue, ne dis pas de regarder plus haut, ne promets pas de l'envoyer ou de la renvoyer.`);
  }
  if (a.notReceived && !paymentTopic) {
    plan.context = "media_request";
    if (facts.nonReceiptCount >= 3) {
      // Trois « je n'ai rien reçu » : plus aucune promesse, un humain vérifie.
      plan.fixedText = pickFallback("not_received_handoff", recentAiTexts0);
      add({ type: "HANDOFF_TO_HUMAN", reason: `Le contact signale ${facts.nonReceiptCount} fois ne pas avoir reçu la photo` });
      return plan;
    }
    if (facts.hadRealMedia && !facts.pendingRequest && facts.falseClaims === 0) {
      // Une photo est réellement partie (Telegram l'a acceptée) : on le dit simplement, sans renvoyer (anti-doublon).
      const at = facts.lastRealMediaAt ? PARIS_HM.format(new Date(facts.lastRealMediaAt)) : null;
      const when = at ? ` à ${at}` : "";
      const opts = [`De mon côté elle est bien partie${when}. Elle n'apparaît pas dans la discussion ?`, `Elle est partie${when} de mon côté, c'est bizarre. Tu ne la vois toujours pas ?`];
      plan.fixedText = opts.find((o) => !recentAiTexts0.includes(o)) ?? opts[0];
      return plan;
    }
    // Rien n'est parti : on le reconnaît honnêtement, puis on envoie maintenant si c'est possible.
    plan.honestNotSent = true;
  }

  // 3. Message ambigu : courte clarification, sans appel au modèle (sauf relance d'une demande de photo en attente).
  if (a.ambiguous && a.clarification && !pendingFollowUp && !plan.honestNotSent && !photoAccept) { plan.fixedText = a.clarification; return plan; }

  // 4. Plateformes externes et rencontres : jamais d'action inventée.
  if (a.whatsapp) {
    plan.guidance.push("WhatsApp, Snapchat, Instagram, TikTok, numéro de téléphone ou e-mail : tu n'as aucun compte à donner et tu ne peux rien faire là-bas (ni écrire, ni ajouter, ni suivre). Dis simplement que tu préfères rester ici sur Telegram. N'invente aucun compte, aucun numéro et aucun problème de réseau.");
    plan.fallback = "whatsapp";
  }
  if (a.lang && a.lang !== "fr") {
    const name = { en: "anglais", it: "italien", es: "espagnol" }[a.lang];
    plan.guidance.push(`La personne écrit en ${name} : réponds en ${name}, simplement, même si la conversation était en français avant.`);
  }
  if (a.call) {
    plan.guidance.push("Appel (audio ou vidéo) : tu ne fais pas d'appels et tu n'as vu passer aucun appel. Dis simplement et gentiment que tu préfères discuter ici par messages, une seule fois, sans te justifier par ta nature virtuelle. Ne promets jamais d'appeler, de rappeler ou de décrocher, et n'invente aucune excuse (occupée, réseau, pas vu l'appel).");
    plan.fallback ??= "call";
  }
  if (a.meeting) {
    plan.guidance.push("Demande de rencontre : tu ne rencontres personne en vrai et tu ne proposes aucun lieu ni rendez-vous. Dis simplement que tu préfères qu'on discute ici, sans te justifier par ta nature virtuelle.");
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

  // 6. Demande commerciale explicite → offre exacte (prix, description). Jamais de proposition non sollicitée.
  //    Après un refus général, seule une nouvelle demande explicite (prix, achat) rouvre les propositions.
  // « Ne me contacte plus » : refus conservé. S'il revient de lui-même, on répond à sa demande, sans relance ni offre automatique.
  if (cs.doNotContact) {
    plan.guidance.push("Cette personne a demandé à ne plus être contactée et revient d'elle-même : réponds seulement à ce qu'elle demande, brièvement, sans relancer, sans question pour prolonger, sans proposer d'offre, de prix, de lien ni de contenu payant.");
  }
  const explicit = !cs.doNotContact && (intent === "price_question" || intent === "purchase_intent" || (intent === "exclusive_question" && !cs.optout));
  if (explicit) {
    plan.context = "commercial_interest";
    plan.statusEvent = cs.optout ? "optin" : "explicit_interest";
    // La bonne offre du catalogue selon la demande (photo, nombre de photos, pack nommé), sans appel IA.
    const star = s.starsEnabled
      ? chooseStarOffer((s.starOffers ?? []).filter((o) => !offerSellable(o) && offerAllowed({ ...cs, optout: false }, true, o.id).ok), a.raw)
      : null;
    if (star) {
      const before = plan.actions.length;
      add({ type: "PRESENT_STARS_OFFER", offer_id: star.id });
      if (plan.actions.length > before) plan.starsOffer = star;
    }
    if (!plan.starsOffer) {
      plan.wantsOffer = true;
      add({ type: "PRESENT_OFFER", intent });
    }
    plan.guidance.push("Si aucune offre n'est jointe, ne donne aucun prix ni lien et ne promets rien.");
  } else if (COMMERCIAL_INTENTS.includes(intent) || cs.optout || s.declined) {
    plan.guidance.push("Ne parle ni de prix, ni d'offre, ni de contenu payant : la personne n'a rien demandé d'explicite ou a refusé les propositions.");
  }

  // 7. Médias gratuits : envoi direct quand la personne le demande (ou relance une demande jamais satisfaite).
  //    La photo choisie doit correspondre à la demande (face, dos, miroir…) ; sinon on le dit, sans photo sans rapport.
  const wantKind: "photo" | "video" | null = a.media === "video" ? "video" : (a.media === "photo" || pendingFollowUp || plan.honestNotSent || photoAccept) ? "photo" : null;
  if (wantKind && !plan.wantsOffer && !plan.starsOffer) {
    plan.context = "media_request";
    const kind = wantKind;
    const spec = a.photoSpec.length ? a.photoSpec : facts.pendingRequest?.spec ?? [];
    // Excuse dite une seule fois : la répéter à chaque message ressemble à une boucle.
    const alreadySorry = s.recent.some((m) => m.role === "ai" && /n'(?:était|est) pas partie|rien n'est parti/u.test(m.text));
    const sorry = (plan.honestNotSent || facts.falseClaims > 0) && !alreadySorry ? "Tu as raison, elle n'était pas partie, désolée. " : "";
    // Jamais de preview gratuite après un refus d'offre, un refus commercial ou une demande d'arrêt.
    const st = s.freeMediaEnabled && !s.declined && !cs.optout && !cs.doNotContact ? freeMediaStatus(s.catalog, s.deliveries, kind, s.now ?? Date.now()) : null;
    const recentAiTexts = s.recent.filter((m) => m.role === "ai").map((m) => m.text.trim());
    // Précision demandée (face, miroir…) absente de TOUT le catalogue gratuit : on le dit, quelle que soit l'histoire des envois.
    const specAll = kind === "photo" && st ? matchSpec(s.catalog.filter((m) => m.tier === "free" && m.kind === "photo"), spec) : null;
    if (st && st.available > 0 && specAll?.unmet.length) {
      plan.fixedText = sorry + specUnavailable(specAll.unmet, recentAiTexts);
      plan.freeMediaRule = "spec_unavailable";
    } else if (st && st.available > 0 && !st.unseen.length) {
      // Toutes les photos gratuites ont déjà été vues par ce contact : aucune répétition, jamais.
      plan.fixedText = sorry + pickFallback("all_seen", recentAiTexts);
      plan.freeMediaRule = "all_seen";
      if (recentAiTexts.some((t) => FALLBACKS.all_seen.some((f) => t.endsWith(f)))) add({ type: "HANDOFF_TO_HUMAN", reason: "Toutes les photos gratuites déjà envoyées : le contact en redemande" });
    } else if (st && st.unseen.length && st.sentToday) {
      // Quota du jour déjà utilisé : pas de nouvelle photo gratuite aujourd'hui.
      plan.fixedText = sorry + pickFallback("daily_used", recentAiTexts);
      plan.freeMediaRule = "daily_quota";
    } else if (st && st.unseen.length) {
      const m = kind === "photo" ? matchSpec(st.unseen, spec) : { items: st.unseen, unmet: [] as PhotoSpec[] };
      if (!m.items.length) {
        plan.fixedText = sorry + specUnavailable(m.unmet, recentAiTexts);
        plan.freeMediaRule = "spec_unavailable";
      } else {
        const item = pickFreeMedia(m.items, s.random ?? Math.random)!;
        plan.freeMediaRule = "sent_new";
        add({ type: kind === "photo" ? "SEND_FREE_PHOTO" : "SEND_FREE_VIDEO", media: item, caption: item.caption ?? null } as Action);
        // Demande courte (« envoie une photo ») : légende fixe, sans appel NoTrack (légende du propriétaire, sinon une phrase
        // courte jamais répétée). Message plus long (il dit autre chose) : le modèle écrit la légende.
        const accepted = plan.actions.some((x) => x.type === "SEND_FREE_PHOTO" || x.type === "SEND_FREE_VIDEO");
        const shortAsk = a.raw.trim().length <= 80 && (!a.raw.includes("?") || /photo|pic|selfie|vid[ée]o/iu.test(a.raw));
        if (accepted && !sorry && shortAsk) {
          plan.fixedText = freeCaption(item, recentAiTexts);
          plan.avoidedReason = "free_media_caption";
        }
        plan.guidance.push(`Une vraie ${kind === "photo" ? "photo" : "vidéo"} est jointe à ce message par le système : écris seulement une légende courte et naturelle (une phrase), sans la décrire en détail ni dire « je t'envoie ».`);
        if (sorry) plan.guidance.push("La photo précédente n'était jamais partie : reconnais-le en quelques mots (« celle-ci est bien partie, désolée pour tout à l'heure »), sans parler de réseau.");
      }
    } else if (kind === "photo" && (sorry || a.raw.length <= 140)) {
      // Aucune photo ne peut partir : on le dit clairement, sans promesse.
      // Une vraie photo est déjà partie plus tôt : jamais « je ne t'ai rien envoyé », seulement l'excuse pour la dernière.
      plan.fixedText = sorry
        ? pickFallback(facts.hadRealMedia ? "last_not_sent" : "photo_not_sent", recentAiTexts)
        : pickFallback(facts.hadRealMedia ? "no_other_photo" : "no_free_photo", recentAiTexts);
    } else {
      plan.guidance.push(kind === "video" ? "Tu n'envoies pas de vidéo ici : dis-le simplement, sans promettre." : "Aucune photo ne peut être envoyée automatiquement ici : ne dis pas que tu en envoies une et ne promets rien.");
      plan.fallback ??= kind === "video" ? "no_video" : "no_free_photo";
    }
  } else if (!plan.wantsOffer && !plan.starsOffer && plan.context === "normal") {
    if (["compliment", "light_flirt"].includes(intent)) plan.context = "flirt";
  }
  // Photo demandée mais aucune photo gratuite ne peut partir (toutes vues, quota du jour, aucune gratuite) :
  // l'offre Stars adaptée est présentée à la place, sans appel IA. Jamais après un refus, un « ne plus contacter »,
  // un indice de minorité ou une situation sensible (validateAction), ni quand la précision demandée n'existe pas.
  const photoBlocked = wantKind === "photo" && !plan.starsOffer && !plan.wantsOffer
    && !plan.actions.some((x) => x.type === "SEND_FREE_PHOTO") && plan.freeMediaRule !== "spec_unavailable";
  if (photoBlocked && s.starsEnabled && !cs.optout && !cs.doNotContact && !s.declined) {
    const star = chooseStarOffer((s.starOffers ?? []).filter((o) => !offerSellable(o) && offerAllowed(cs, true, o.id).ok), a.raw);
    if (star) {
      const before = plan.actions.length;
      add({ type: "PRESENT_STARS_OFFER", offer_id: star.id });
      if (plan.actions.length > before) { plan.starsOffer = star; plan.context = "commercial_interest"; plan.statusEvent ??= "explicit_interest"; }
    }
  }
  if (plan.context === "flirt") plan.guidance.push("Ton léger et taquin possible, sans compliment tout fait ni question systématique.");
  plan.guidance.push(catalogGuidance(sellableOf(s)));
  plan.guidance.push("N'affirme jamais avoir envoyé une photo, une vidéo, un lien, un message ailleurs, ni avoir reçu un paiement : seul le système le fait. Ne promets jamais d'envoyer ou de renvoyer une photo. N'invente aucun problème de réseau.");
  // Secours « elle n'est pas partie » seulement s'il est vrai : photo demandée ou annoncée, et aucun vrai envoi depuis.
  if ((facts.pendingRequest || facts.falseClaims > 0 || plan.honestNotSent) && !plan.actions.some((x) => x.type === "SEND_FREE_PHOTO")) plan.fallback ??= facts.hadRealMedia ? (facts.falseClaims ? "last_not_sent" : "no_other_photo") : "photo_not_sent";
  // Juste après une vraie photo, « voilà », « revoilà », « tiens » seraient lus comme un nouvel envoi : contexte photo.
  const lastOutMsg = [...s.recent].reverse().find((m) => m.role !== "contact");
  if (lastOutMsg && /^\[(?:Photo envoyée|Aperçu envoyé)\]|^\[photo\]$/iu.test(lastOutMsg.text.trim())) plan.photoTalk = true;
  // Évocation unique des contenus payants : seulement dans une discussion ordinaire, quand le modèle écrit de toute façon
  // (aucun appel en plus), jamais pendant une demande de média, un sujet de paiement, un refus ou une situation sensible.
  const quietTurn = (plan.context === "normal" || plan.context === "flirt") && !plan.wantsOffer && !plan.starsOffer && !plan.fixedText
    && !plan.actions.length && !a.call && !a.meeting && !a.whatsapp && !vctx.underage && !cs.optout && !cs.doNotContact && !s.declined
    && !s.confirmedPayments.length && ["neutral", "hesitant"].includes(plan.qualification)
    // Discussion vraiment ordinaire : jamais pendant une demande de photo, vidéo ou vocal, ni quand un repli est prévu.
    && SOFT_OFFER_INTENTS.includes(intent) && !plan.photoTalk && !plan.voiceTalk && !plan.fallback;
  // La phrase d'évocation est ajoutée telle quelle à la réponse (runTurn) : le modèle l'ignorait (0 sur 15 en production).
  if (s.softOffer && quietTurn) plan.softOffer = true;
  // Offre proposée d'elle-même : la réponse part normalement, l'offre exacte suit. Elle remplace l'évocation.
  if (quietTurn) {
    const pro = proactiveStar();
    if (pro === "link") { plan.proactiveLink = true; plan.softOffer = false; }
    else if (pro) { plan.proactiveStars = pro; plan.softOffer = false; }
  }
  return plan;
}

/** Légende d'une preview gratuite sans appel IA : celle du propriétaire si elle existe, sinon une courte phrase non répétée. */
const FREE_CAPTIONS = ["Tiens, rien que pour toi 😘", "Celle-ci, je l'aime bien 🤭", "Cadeau 😏", "Pour toi 😊"];
export function freeCaption(item: MediaItem, recentAi: string[]): string {
  const own = String(item.caption ?? "").trim();
  if (own) return own;
  return FREE_CAPTIONS.find((c) => !recentAi.some((t) => t.includes(c))) ?? FREE_CAPTIONS[0];
}

// ---------- Exécution ----------
export type ActionLog = {
  operation_id: string | null; action: string; status: "proposed" | "executed" | "refused" | "failed" | "unconfirmed" | "skipped";
  context: Context; intent: string; media_ref?: string | null; telegram_message_id?: number | null; error?: string | null; detail?: Record<string, unknown>;
};

export interface Deps {
  replyId: number;
  /** contactCap : plafond d'appels du contact re-vérifié à la réservation (mode actif) ; lève ContactBudgetReached au-delà. */
  llm(guidance: string[], opts?: { contactCap?: number | null }): Promise<string | null>;
  offer(intent: IntentResult, proactive?: boolean): Promise<{ text: string; linkIds: number[] } | null>;
  /** operationId : intention d'envoi déjà réservée (le texte exact y est enregistré avant l'appel Telegram). */
  sendText(text: string, operationId?: string): Promise<{ message_id: number }>;
  sendMedia(kind: "photo" | "video", item: MediaItem, caption: string | null): Promise<{ message_id: number }>;
  reserve(operationId: string): Promise<boolean>;
  log(entry: ActionLog): Promise<void>;
  newContactMessagesSince(iso: string | undefined): Promise<number>;
  handoff(reason: string): Promise<void>;
  markDeclined(reason: string): Promise<void>;
  track(kind: string, detail: Record<string, unknown>): Promise<void>;
  sleep(ms: number): Promise<void>;
  // Facultatifs (les anciens tests ne les fournissent pas).
  recordRefusal?(r: { scope: "offer" | "commercial" | "all"; kind: string; offer_id: number | null }): Promise<{ cancelled: number }>;
  setStatus?(ev: StatusEvent, reason: string): Promise<void>;
  presentStars?(offer: StarOffer): Promise<PresentResult>;
  suspendAI?(s: { kind: string; reason: string }): Promise<{ cancelled: number }>;
  /** Budget IA par contact atteint : IA suspendue (« À examiner »), sans changer la catégorie commerciale. */
  suspendBudget?(reason: string): Promise<{ cancelled: number }>;
}

export type TurnResult = {
  outcome: "sent" | "draft" | "skipped" | "nothing" | "requeue" | "failed" | "unconfirmed";
  text: string | null; plan: Plan; reason?: string; providerError?: ProviderUnavailable;
  proactiveShown?: StarOffer;       // offre Stars proposée d'elle-même, réellement affichée après la réponse
  proactiveLinkShown?: boolean;     // lien Dropp proposé de lui-même, réellement envoyé après la réponse
};

export async function runTurn(d: Deps, s: TurnState): Promise<TurnResult> {
  // Toute réponse du modèle passe par ici : une note interne recopiée n'est jamais envoyée.
  const llm = async (g: string[], o?: { contactCap?: number | null }) => {
    const raw = await d.llm(g, o);
    const clean = stripInternalNotes(raw);
    if (raw && clean !== raw.trim()) await d.track("quality_fix", { issues: ["internal_note"] });
    return clean;
  };
  const plan = decideTurn(s);
  const base = { context: plan.context, intent: plan.analysis.intent.intent };
  const recentAi = s.recent.filter((m) => m.role === "ai").map((m) => m.text).slice(-8).reverse();
  // Anti-répétition : toutes les réponses de l'historique chargé (≈ 20 dernières), pas seulement les 8 dernières.
  // En production, les phrases répétées l'étaient 10 à 24 réponses plus tard (conversations rapides).
  const recentAiWide = s.recent.filter((m) => m.role === "ai").map((m) => m.text).reverse();
  for (const r of plan.refused) await d.log({ ...base, operation_id: null, action: r.action.type, status: "refused", error: r.reason });
  if (plan.skip) {
    if (plan.avoidedReason) await d.track("ai_call_avoided", { reason: plan.avoidedReason });
    return { outcome: "skipped", text: null, plan, reason: plan.skip };
  }
  if (plan.markDeclined) await d.markDeclined(plan.markDeclined);
  // Refus et statut : enregistrés immédiatement (persistants, avant tout envoi).
  const refusalAct = plan.actions.find((x) => x.type === "RECORD_REFUSAL") as Extract<Action, { type: "RECORD_REFUSAL" }> | undefined;
  if (refusalAct) {
    const r = d.recordRefusal ? await d.recordRefusal({ scope: refusalAct.scope, kind: refusalAct.kind, offer_id: refusalAct.offer_id }) : { cancelled: 0 };
    await d.log({ ...base, operation_id: operationId(d.replyId, refusalAct), action: "RECORD_REFUSAL", status: "executed", detail: { scope: refusalAct.scope, kind: refusalAct.kind, offer_id: refusalAct.offer_id, cancelled: r.cancelled } });
  }
  if (plan.statusEvent && d.setStatus) await d.setStatus(plan.statusEvent, plan.refusal ? `Refus : ${plan.refusal.kind}` : plan.context);
  if (plan.suspend) {
    // Sans dépendance de suspension (anciens tests), on n'envoie rien non plus : jamais de réponse après un refus d'achat.
    const r = d.suspendAI ? await d.suspendAI(plan.suspend) : { cancelled: 0 };
    await d.log({ ...base, operation_id: `${d.replyId}:SUSPEND_AI`, action: "SUSPEND_AI", status: "executed", detail: { kind: plan.suspend.kind, reason: plan.suspend.reason, cancelled: r.cancelled } });
    await d.track("ai_call_avoided", { reason: "not_paid_suspended" });
    return { outcome: "skipped", text: null, plan, reason: `IA suspendue (Pas payé) : ${plan.suspend.reason}` };
  }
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

  // Offre Stars : présentée telle quelle (prix et description), sans appel IA.
  if (plan.starsOffer) {
    const o = plan.starsOffer;
    const op = `${d.replyId}:PRESENT_STARS_OFFER:${o.id}`;
    if (s.mode === "validation") {
      await d.log({ ...base, operation_id: null, action: "PRESENT_STARS_OFFER", status: "proposed", detail: { offer_id: o.id } });
      return { outcome: "draft", text: offerText(o, s.termsLine ?? null), plan };
    }
    if (await d.newContactMessagesSince(s.batch[s.batch.length - 1]?.at)) return { outcome: "requeue", text: null, plan, reason: "Nouveaux messages pendant la préparation" };
    if (d.presentStars && (await d.reserve(op))) {
      const r = await d.presentStars(o);
      if (r.ok) {
        await d.log({ ...base, operation_id: op, action: "PRESENT_STARS_OFFER", status: "executed", telegram_message_id: r.messageId, detail: { offer_id: o.id, order_id: r.orderId, star_count: o.star_count } });
        await d.track("ai_call_avoided", { reason: "stars_offer" });
        return { outcome: "sent", text: r.text, plan };
      }
      await d.log({ ...base, operation_id: op, action: "PRESENT_STARS_OFFER", status: r.alreadyOpen ? "skipped" : "failed", error: r.reason.slice(0, 300) });
      if (r.alreadyOpen) text = pickFallback("stars_open", recentAi);
      else plan.guidance.push("L'offre n'a pas pu être affichée : ne donne aucun prix et ne promets rien, dis simplement que tu regardes ça.");
    }
  }
  if (plan.wantsOffer) {
    const o = await d.offer(plan.offerIntent ?? plan.analysis.intent);
    if (o) {
      text = o.text; isOffer = true;
      for (const id of o.linkIds) await d.log({ ...base, operation_id: `${d.replyId}:CREATE_PAYMENT_LINK:${id}`, action: "CREATE_PAYMENT_LINK", status: "executed", detail: { link_id: id } });
    } else await d.log({ ...base, operation_id: null, action: "PRESENT_OFFER", status: "skipped", error: "Aucune offre disponible (refus, délai de 24 h ou catalogue vide)" });
  }
  if (!text && plan.fixedText) text = plan.fixedText;
  if (text) await d.track("ai_call_avoided", { reason: plan.avoidedReason ?? (isOffer ? "offer_text" : "fixed_text") });
  // Budget IA par contact : contrôlé juste avant l'appel au modèle (les réponses sans modèle ne coûtent rien).
  // Un intérêt clair dans ce lot (prix, achat) l'emporte : la réponse part, l'offre exacte a priorité.
  // Seul un intérêt exprimé dans CE lot passe outre (le statut « Intéressé » élargit la limite, il ne la supprime pas).
  const clearInterest = plan.context === "commercial_interest" || plan.qualification === "customer"
    || (["interested", "price_question"].includes(plan.qualification) && turnShowsInterest(plan.analysis.raw, plan.analysis.intent.intent, !!s.offerPending));
  const budgetDetail = () => ({ reason: s.budget?.reason ?? null, limit_calls: s.budget?.limitCalls ?? null, limit_usd: s.budget?.limitUsd ?? null, qualification: plan.qualification });
  const suspendForBudget = async (reason: string): Promise<TurnResult> => {
    // Clôture : UN message fixe (aucun appel NoTrack) AVANT la suspension, sinon le contrôle d'envoi le bloquerait.
    // Après la suspension, le moteur ne tourne plus pour ce contact : aucune boucle de réponses gratuites possible.
    // La suspension a lieu même si la clôture échoue (réservation refusée par la base, panne) : sans cela, chaque
    // nouveau message du contact relançait un tour en échec, sans réponse ni suspension.
    let closing: string | null = null;
    try { closing = await sendBudgetClosing(); } catch (e) {
      await d.log({ ...base, operation_id: null, action: "SEND_TEXT", status: "failed", error: ("Clôture budget : " + String((e as Error)?.message ?? e)).slice(0, 300) });
    }
    const r = d.suspendBudget ? await d.suspendBudget(reason) : { cancelled: 0 };
    await d.log({ ...base, operation_id: `${d.replyId}:SUSPEND_AI_BUDGET`, action: "SUSPEND_AI_BUDGET", status: "executed", detail: { ...budgetDetail(), reason, cancelled: r.cancelled, closing: closing ? "sent" : "none" } });
    await d.track("ai_call_avoided", { reason: "budget_suspended" });
    if (closing) return { outcome: "sent", text: closing, plan, reason: `IA suspendue (À examiner) après clôture : ${reason}` };
    return { outcome: "skipped", text: null, plan, reason: `IA suspendue (À examiner) : ${reason}` };
  };
  const sendBudgetClosing = async (): Promise<string | null> => {
    const lastAi = [...s.recent].reverse().find((m) => m.role === "ai")?.text ?? null;
    const elig = budgetClosingEligibility({
      mode: s.mode, batchText: s.batch.map((m) => m.text).join(" "), lastAi, commercial: s.commercial,
      offerPending: !!s.offerPending, starsOfferPlanned: !!plan.starsOffer, handoffOpen: s.handoffOpen,
      underageHistory: s.underageHistory, refusalScope: plan.refusal?.scope ?? null, purchaseInterest: clearInterest,
    });
    if (!elig.ok) { await d.track("budget_closing_skipped", { reason: elig.reason }); return null; }
    // Le 2e segment de l'identifiant est l'action enregistrée : il doit figurer dans conversation_actions_action_check.
    const op = `${d.replyId}:SEND_TEXT:budget_closing`;
    if (!(await d.reserve(op))) return null; // reprise de la même réponse : jamais un second envoi
    const closing = pickBudgetClosing(recentAiWide);
    try {
      const res = await d.sendText(closing, op);
      await d.log({ ...base, operation_id: op, action: "SEND_TEXT", status: "executed", telegram_message_id: res.message_id, detail: { text: closing, kind: "budget_closing" } });
      await d.track("ai_call_avoided", { reason: "budget_closing" });
      return closing;
    } catch (e) {
      // Propriétaire intervenu, IA suspendue entre-temps, ou échec Telegram : pas de nouvel essai, la suspension a lieu.
      const err = e instanceof TelegramSendError ? e : null;
      await d.log({ ...base, operation_id: op, action: "SEND_TEXT", status: isAbort(e) ? "skipped" : err && !err.definite ? "unconfirmed" : "failed", error: String((e as Error)?.message ?? e).slice(0, 300) });
      return null;
    }
  };
  // Intérêt clair mais aucune offre possible (délai de 24 h, catalogue vide) : la réponse du modèle reste plafonnée
  // à la limite « intérêt exprimé ». Avant, ce cas n'avait aucun plafond.
  // Achat engagé dans ce lot (« je veux acheter », « le paiement ne passe pas ») : plafond du niveau 3 (45 appels).
  const engagedNow = clearInterest && turnShowsEngagement(plan.analysis.intent.intent);
  const ic = interestCap(s.budget, engagedNow);
  if (!text && clearInterest && ic.exceeded) {
    return await suspendForBudget(`Budget IA par contact atteint : ${s.budget?.calls ?? 0} appels IA sans achat (limite ${ic.cap}, ${engagedNow || s.budget?.level === 3 ? "achat engagé" : "intérêt exprimé"})`);
  }
  if (!text && s.budget && s.budget.verdict !== "allow" && !clearInterest) {
    if (s.budget.verdict === "suspend") return await suspendForBudget(s.budget.reason ?? "Budget IA par contact atteint");
    await d.track("budget_would_suspend", budgetDetail()); // simulation : rien ne change pour le contact
  }
  // Mode actif : la réservation de l'appel re-vérifie le plafond du contact (deux tours simultanés ne le dépassent pas).
  const contactCap = s.budget?.enforce ? (clearInterest ? ic.cap : s.budget.limitCalls) : null;
  // Réécritures (répétition, fausse annonce) : même plafond que le premier appel. À la limite, pas de réécriture
  // (repli ou rien) : la suspension « À examiner » se fera au tour suivant, jamais au milieu d'une réponse.
  const capOpt = contactCap !== null ? { contactCap } : undefined;
  const rewrite = (g: string[]) => llm(g, capOpt).catch((e) => { if (e instanceof ContactBudgetReached) return null; throw e; });
  if (!text) {
    let generated: string | null = null;
    try {
      try {
        generated = await llm(plan.guidance, capOpt);
      } catch (e) {
        if (e instanceof ContactBudgetReached) return await suspendForBudget(e.reason);
        throw e;
      }
      if (generated) {
        let q = qualityFix(generated, recentAiWide, { maxEmojis: s.maxEmojis });
        if (!q.text && (q.issues.includes("near_duplicate") || q.issues.includes("empty_after_fix"))) {
          // Une seule régénération, avec la consigne d'éviter la tournure répétée (pas de phrase toute faite à la place).
          const again = await rewrite([...plan.guidance, `Ta réponse ressemblait trop à un message déjà envoyé (« ${recentAi[0]?.slice(0, 80) ?? ""} »). Formule autrement, avec une autre ouverture.`]);
          q = again ? qualityFix(again, recentAiWide, { maxEmojis: s.maxEmojis }) : q;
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

  // Validateur d'affirmations : rien n'est affirmé ni promis sans preuve système.
  if (text && !isOffer && !plan.fixedText) {
    const ctx = {
      photoAttached: !!media && media.media.kind === "photo" && s.mode === "auto",
      videoAttached: !!media && media.media.kind === "video" && s.mode === "auto",
      linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false,
      photoContext: plan.photoTalk || plan.context === "media_request", receiptConfirmed: plan.analysis.receivedConfirmed,
      realMediaSent: !!plan.facts?.hadRealMedia && (plan.facts?.nonReceiptCount ?? 0) === 0,
      // Appel évoqué par la personne dans ses derniers messages (pas seulement le dernier lot) : « 20h ça me va » y répond.
      callContext: !!(plan.analysis.call || plan.analysis.meeting) || [...s.batch, ...s.recent.filter((m) => m.role === "contact").slice(-3)].some((m) => m.role === "contact" && mentionsCall(m.text)),
      // La personne parle elle-même d'IA, de bot, de « réelle » : la réponse honnête n'est jamais retirée.
      identityAsked: isIdentityQuestion(plan.analysis.raw) || identityTopic([...s.batch, ...s.recent.filter((m) => m.role === "contact").slice(-2)].map((m) => m.text)),
      voiceContext: plan.voiceTalk,
      sellable: sellableOf(s),
    };
    const v = validateClaims(text, ctx);
    if (v.violations.length) {
      await d.track("claim_blocked", { violations: v.violations });
      await d.log({ ...base, operation_id: null, action: "SEND_TEXT", status: "refused", error: `Affirmation non confirmée bloquée : ${v.violations.join(", ")}`, detail: { blocked_text: text.slice(0, 300) } });
      // Après une fausse annonce de photo, le sujet EST la photo : « voilà », « tiens », « c'est en route » désignent un envoi.
      // Le reste du message et la régénération sont donc revalidés dans ce contexte (sinon « Voilà 🤭 » passait).
      // Même chose après un faux vocal : « voilà », « tiens », « je te l'envoie » désignent alors le vocal.
      const photoBlocked = v.violations.some((x) => x.startsWith("photo") || x === "preview_referenced");
      const voiceBlocked = v.violations.includes("voice_sent");
      const ctx2 = { ...ctx, photoContext: ctx.photoContext || photoBlocked, voiceContext: ctx.voiceContext || voiceBlocked };
      text = v.text && (!(photoBlocked || voiceBlocked) || !validateClaims(v.text, ctx2).violations.length) ? v.text : null;
      if (!text && !media) {
        // Une seule régénération avec la raison du refus ; jamais de formule creuse sans rapport.
        const again = await rewrite([...plan.guidance, "Ta réponse précédente annonçait ou promettait quelque chose qui n'a pas eu lieu ou qui est impossible (photo, vocal, vidéo, lien, appel, message sur une autre appli, paiement réglé, commande envoyée, offre ou prix hors catalogue, préparation en cours…), ou parlait de ta nature virtuelle sans qu'on te le demande. Réécris-la sans rien annoncer, proposer ni promettre, et sans parler d'IA ni de virtuel : réponds simplement et naturellement à la personne."]).catch(() => null);
        const v2 = again ? validateClaims(qualityFix(again, recentAi, { maxEmojis: s.maxEmojis }).text ?? "", ctx2) : null;
        const fb = plan.fallback ?? (voiceBlocked ? "no_voice" : null);
        text = v2 && !v2.violations.length && v2.text ? v2.text : fb ? pickFallback(fb, recentAi) : null;
      }
    }
  }
  // Contrôle qualité final : pas de formule creuse ni de répétition exacte d'un message récent.
  if (text && !isOffer && !plan.fixedText) {
    const fc = finalCheck(text, recentAi);
    if (fc.issues.length) {
      await d.track("quality_fix", { issues: fc.issues });
      text = fc.text ?? (plan.fallback ? pickFallback(plan.fallback, recentAi) : null);
    }
  }
  // Naturel : pas d'au revoir non sollicité (relance des boucles de politesse) ni de question à chaque message.
  if (text && !isOffer && !plan.fixedText) {
    const issues: string[] = [];
    const contactTexts = s.batch.filter((m) => m.role === "contact").map((m) => m.text);
    const a1 = stripUnpromptedClosing(text, contactTexts);
    if (a1 !== text) { issues.push("closing_stripped"); text = a1; }
    const a2 = trimSystematicQuestion(text, recentAi);
    if (a2 !== text) { issues.push("question_trimmed"); text = a2; }
    if (issues.length) await d.track("quality_fix", { issues });
  }
  // Refus d'offre, propositions coupées ou demande d'arrêt : le modèle ne relance jamais de lui-même les contenus payants.
  if (text && !isOffer && !plan.fixedText && !media && (s.declined || s.commercial?.optout || s.commercial?.doNotContact)) {
    const pt = stripPaidTease(text);
    if (pt.removed) {
      await d.track("quality_fix", { issues: ["paid_tease_stripped"] });
      text = pt.text || null;
    }
  }
  // Évocation unique des contenus payants : phrase fixe ajoutée à la fin, seulement si la réponse n'en parle pas déjà.
  if (plan.softOffer && text && !isOffer && !plan.fixedText && !mentionsPaidContent(text)) {
    const line = softOfferLine(sellableOf(s).kinds, recentAiWide);
    if (line) text = appendSoftOffer(text, line, s.maxEmojis);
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
        // IA suspendue entre la décision et l'envoi : on arrête tout, sans nouvel essai ni message d'excuse.
        if (isAbort(e)) throw e;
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
    // Le contact a lu « je réessaie » : on lui dit honnêtement que la photo n'est pas partie (aucune nouvelle promesse).
    const final = pickFallback("photo_failed_final", recentAi);
    try {
      const r = await d.sendText(final);
      await d.log({ ...base, operation_id: `${d.replyId}:SEND_TEXT:failed_final`, action: "SEND_TEXT", status: "executed", telegram_message_id: r.message_id, detail: { text: final } });
    } catch (_) { /* l'humain est déjà prévenu */ }
    return { outcome: "failed", text: null, plan, reason: second === "duplicate" ? "duplicate" : second.message };
  }

  // Texte : intention réservée avant l'appel (identifiant unique par réponse). Une reprise de la même réponse
  // retrouve la réservation et n'envoie rien une seconde fois.
  const action = isOffer ? "PRESENT_OFFER" : "SEND_TEXT";
  const op = `${d.replyId}:${action}`;
  if (!(await d.reserve(op))) {
    return { outcome: "unconfirmed", text: null, plan, reason: "Envoi déjà tenté pour cette réponse (reprise) : aucun nouvel essai pour éviter un doublon" };
  }
  try {
    const res = await d.sendText(text!, op);
    await d.log({ ...base, operation_id: op, action, status: "executed", telegram_message_id: res.message_id });
    // Évocation unique : comptée dès qu'une réponse est partie avec la consigne (au plus une fois, mentionnée ou non).
    if (plan.softOffer) await d.track("soft_offer_attempt", { mentioned: mentionsPaidContent(text!) });
    const proactiveShown = await presentProactive(d, s, plan, base);
    const proactiveLinkShown = await presentProactiveLink(d, s, plan, base, recentAi);
    return { outcome: "sent", text, plan, ...(proactiveShown ? { proactiveShown } : {}), ...(proactiveLinkShown ? { proactiveLinkShown } : {}) };
  } catch (e) {
    // Arrêt volontaire (suspension, intervention du propriétaire) : rien n'est parti, on remonte tel quel.
    if (isAbort(e)) throw e;
    // Refus explicite de Telegram : échec certain. Pas de réponse (délai, coupure) : résultat incertain, jamais réessayé.
    const err = e instanceof TelegramSendError ? e : new TelegramSendError(String((e as Error)?.message ?? e), false);
    await d.log({ ...base, operation_id: op, action, status: err.definite ? "failed" : "unconfirmed", error: err.message });
    return { outcome: err.definite ? "failed" : "unconfirmed", text: null, plan, reason: err.message };
  }
}

/** Offre proposée d'elle-même, juste après la réponse : jamais si le contact a écrit entre-temps, au plus une fois par réponse. */
async function presentProactive(d: Deps, s: TurnState, plan: Plan, base: { context: Context; intent: string }): Promise<StarOffer | null> {
  const o = plan.proactiveStars;
  if (!o || !d.presentStars || s.mode !== "auto") return null;
  if (await d.newContactMessagesSince(s.batch[s.batch.length - 1]?.at)) return null;
  const op = `${d.replyId}:PRESENT_STARS_OFFER:${o.id}`;
  if (!(await d.reserve(op))) return null;
  try {
    const r = await d.presentStars(o);
    if (r.ok) {
      await d.log({ ...base, operation_id: op, action: "PRESENT_STARS_OFFER", status: "executed", telegram_message_id: r.messageId, detail: { offer_id: o.id, order_id: r.orderId, star_count: o.star_count, proactive: true } });
      return o;
    }
    await d.log({ ...base, operation_id: op, action: "PRESENT_STARS_OFFER", status: r.alreadyOpen ? "skipped" : "failed", error: r.reason.slice(0, 300), detail: { proactive: true } });
  } catch (e) {
    if (isAbort(e)) throw e;
    await d.log({ ...base, operation_id: op, action: "PRESENT_STARS_OFFER", status: "failed", error: String((e as Error)?.message ?? e).slice(0, 300), detail: { proactive: true } });
  }
  return null;
}

/** Lien Dropp proposé de lui-même, juste après la réponse (ventes Stars coupées) : mêmes garde-fous que l'offre Stars. */
async function presentProactiveLink(d: Deps, s: TurnState, plan: Plan, base: { context: Context; intent: string }, recentAi: string[]): Promise<boolean> {
  if (!plan.proactiveLink || s.mode !== "auto") return false;
  if (await d.newContactMessagesSince(s.batch[s.batch.length - 1]?.at)) return false;
  // Le refus, le délai de 24 h depuis la dernière offre et le catalogue sont revérifiés par planOffer (decideOffer).
  const o = await d.offer({ intent: "exclusive_question", confidence: 1, signals: ["proactive"] }, true);
  if (!o || recentAi.some((t) => t.trim() === o.text.trim())) return false;
  const op = `${d.replyId}:PRESENT_OFFER:proactive`;
  if (!(await d.reserve(op))) return false;
  try {
    const res = await d.sendText(o.text, op);
    await d.log({ ...base, operation_id: op, action: "PRESENT_OFFER", status: "executed", telegram_message_id: res.message_id, detail: { proactive: true, link_ids: o.linkIds } });
    for (const id of o.linkIds) await d.log({ ...base, operation_id: `${d.replyId}:CREATE_PAYMENT_LINK:${id}`, action: "CREATE_PAYMENT_LINK", status: "executed", detail: { link_id: id, proactive: true } });
    return true;
  } catch (e) {
    if (isAbort(e)) throw e;
    const err = e instanceof TelegramSendError ? e : new TelegramSendError(String((e as Error)?.message ?? e), false);
    await d.log({ ...base, operation_id: op, action: "PRESENT_OFFER", status: err.definite ? "failed" : "unconfirmed", error: err.message.slice(0, 300), detail: { proactive: true } });
    return false;
  }
}
