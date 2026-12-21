// Relais IA V6 — rentabilité des conversations (logique pure, sans réseau, testable).
//
// Trois décisions, toutes déterministes et sans appel au modèle :
//  1. qualifyCommercial : où en est le contact commercialement (intéressé, prix, hésitation, neutre, refus, arrêt, client) ;
//  2. budgetDecision    : le contact a-t-il épuisé son budget IA sans achat ni intérêt clair ? (« À examiner »)
//  3. softOfferDue      : faut-il évoquer, une seule fois, qu'il existe des contenus payants ?
//
// Principes : ne pas avoir encore acheté n'est jamais un refus ; un budget épuisé n'est jamais un « Pas payé » ;
// aucune offre, aucun prix ni aucun média n'est inventé ici (le moteur ne fait que décider QUAND en parler).
import { classifyNoPay } from "./nopay.ts";
import { detectRefusal } from "./commercial.ts";

export type Qualification = "customer" | "do_not_contact" | "refusal" | "interested" | "price_question" | "payment_difficulty" | "hesitant" | "neutral";

/** Intentions commerciales explicites (v4.ts) qui valent intérêt réel. */
const INTEREST_INTENTS = new Set(["purchase_intent", "exclusive_question", "purchase_claimed", "payment_problem"]);
/** Statuts persistés qui valent intérêt déjà exprimé (le contact a demandé une offre ou en a reçu une à sa demande). */
const INTEREST_STATUSES = new Set(["INTERESTED", "OFFER_SENT"]);

export function qualifyCommercial(text: string, ctx: { intent: string; status: string; offerPending: boolean; confirmedPurchase: boolean; doNotContact: boolean }): Qualification {
  if (ctx.doNotContact || ctx.intent === "stop_request" || detectRefusal(text, ctx.offerPending)?.scope === "all") return "do_not_contact";
  const np = classifyNoPay(text, { offerPending: ctx.offerPending });
  if (np.suspend) return "refusal";
  if (ctx.confirmedPurchase || ctx.status === "CUSTOMER") return "customer";
  if (np.signal === "interest" || INTEREST_INTENTS.has(ctx.intent)) return "interested";
  if (np.signal === "price_question" || ctx.intent === "price_question") return "price_question";
  if (np.signal === "payment_difficulty") return "payment_difficulty";
  if (np.signal === "postpone" || np.signal === "weak_refusal" || np.signal === "payment_info") return "hesitant";
  if (INTEREST_STATUSES.has(ctx.status)) return "interested";
  return "neutral";
}

// ---------- Réglages (bot_settings, modifiables par un administrateur uniquement) ----------
export type BudgetMode = "off" | "simulate" | "on";
export type ProfitSettings = {
  mode: BudgetMode;               // off : rien ; simulate : on journalise ce qui serait fait ; on : suspension réelle
  maxCalls: number | null;        // appels IA par contact sans achat (null = pas de limite)
  maxUsd: number | null;          // coût IA cumulé par contact sans achat, en USD (null = pas de limite)
  interestFactor: number;         // niveau 2, contact ayant montré un intérêt clair : limites multipliées (≥ 1)
  engagedFactor: number;          // niveau 3, achat engagé (demande d'achat, clic sur l'offre, paiement commencé) : ≥ interestFactor
  softOfferEnabled: boolean;      // évoquer une fois l'existence de contenus payants
  softOfferAfter: number;         // … après ce nombre de messages du contact sans offre présentée
  proactiveOffer: boolean;        // au même moment, présenter une fois la vraie offre Stars (réglage du propriétaire)
};

export const DEFAULT_PROFIT: ProfitSettings = { mode: "off", maxCalls: 15, maxUsd: 0.03, interestFactor: 2, engagedFactor: 3, softOfferEnabled: false, softOfferAfter: 6, proactiveOffer: false };

export function parseProfitSettings(s: Record<string, unknown> | null | undefined): ProfitSettings {
  const n = (v: unknown, d: number | null) => (v === null || v === undefined || v === "" ? d : Number.isFinite(Number(v)) ? Number(v) : d);
  const mode = s?.contact_budget_mode;
  const interestFactor = Math.max(1, n(s?.contact_interest_factor, DEFAULT_PROFIT.interestFactor) ?? DEFAULT_PROFIT.interestFactor);
  return {
    mode: mode === "on" || mode === "simulate" ? mode : "off",
    maxCalls: s && "contact_max_calls" in s ? n(s.contact_max_calls, null) : DEFAULT_PROFIT.maxCalls,
    maxUsd: s && "contact_max_usd" in s ? n(s.contact_max_usd, null) : DEFAULT_PROFIT.maxUsd,
    interestFactor,
    // Réglage facultatif (absent de la base : 3, soit 45 appels et 0,09 $ avec 15 / 0,03 $). Jamais sous le niveau 2, au plus 10.
    engagedFactor: Math.min(10, Math.max(interestFactor, n(s?.contact_engaged_factor, DEFAULT_PROFIT.engagedFactor) ?? DEFAULT_PROFIT.engagedFactor)),
    softOfferEnabled: s?.soft_offer_enabled === true,
    softOfferAfter: Math.max(2, Math.round(n(s?.soft_offer_after_messages, DEFAULT_PROFIT.softOfferAfter) ?? DEFAULT_PROFIT.softOfferAfter)),
    proactiveOffer: s?.proactive_offer === true,
  };
}

// ---------- Budget par contact ----------
export type ContactSpend = {
  calls: number;            // appels IA réussis pour ce contact depuis la dernière remise à zéro (réactivation)
  usd: number | null;       // coût cumulé correspondant (null si aucun tarif configuré : jamais de coût inventé)
  confirmedPurchase: boolean; // au moins un paiement réellement confirmé (Stars, lien, vente saisie)
  interest: boolean;        // intérêt commercial clair (statut persistant ou intention de ce tour)
  engaged?: boolean;        // achat engagé : demande d'achat explicite, clic sur une offre, paiement Stars commencé
};
/** 1 : contact ordinaire ; 2 : intérêt réel ; 3 : achat engagé. Un client qui a payé n'a pas de limite. */
export type BudgetLevel = 1 | 2 | 3;
export type BudgetVerdict = {
  verdict: "allow" | "simulate" | "suspend"; reason: string | null; limitCalls: number | null; limitUsd: number | null;
  /** Mode actif, sans achat, avec une limite d'appels : le plafond est re-vérifié au moment de réserver l'appel (appels simultanés). */
  enforce?: boolean;
  /** Appels réussis depuis la dernière réactivation (pour le plafond « intérêt exprimé »). */
  calls?: number;
  /** Plafond d'appels d'un contact qui exprime un intérêt clair dans ce lot (limite × multiplicateur). Jamais illimité. */
  interestLimitCalls?: number | null;
  /** Plafond d'appels d'un achat engagé (limite × multiplicateur « achat engagé »). Jamais illimité. */
  engagedLimitCalls?: number | null;
  level?: BudgetLevel;
};

/** Levée quand la réservation d'un appel dépasse le plafond du contact (deux tours simultanés à la limite). Aucun appel n'est fait. */
export class ContactBudgetReached extends Error {
  constructor(public readonly reason: string) { super(reason); this.name = "ContactBudgetReached"; }
}

/** Rang de la réservation parmi les appels du contact (réussis + réservations vivantes, id ≤ la sienne) : au-delà de la limite, refus. */
export function contactRankAllows(rank: number, limit: number | null): boolean {
  return limit === null || limit <= 0 || rank <= limit;
}

/** Intérêt clair exprimé DANS CE LOT (prix, achat, paiement) : il passe avant le budget, pour que l'offre réelle parte.
 *  Le statut persistant « Intéressé » ne suffit pas : il élargit la limite (multiplicateur), il ne la supprime pas. */
export function turnShowsInterest(text: string, intent: string, offerPending: boolean): boolean {
  if (INTEREST_INTENTS.has(intent) || intent === "price_question") return true;
  const np = classifyNoPay(text, { offerPending });
  return !np.suspend && (np.signal === "interest" || np.signal === "price_question");
}

/** Une suspension « À examiner » (budget) est levée par un achat confirmé : livraison et support doivent rester possibles.
 *  Jamais pour un « Pas payé », une suspension manuelle ou une demande de ne plus être contacté. */
export function budgetSuspensionLiftable(source: string | null | undefined, purchased: boolean, doNotContact = false): boolean {
  return source === "budget" && purchased && !doNotContact;
}

/** Multiplicateur d'un niveau (le niveau 3 n'est jamais inférieur au niveau 2). */
export function levelFactor(p: ProfitSettings, level: BudgetLevel): number {
  return level === 3 ? Math.max(p.engagedFactor, p.interestFactor) : level === 2 ? p.interestFactor : 1;
}
export function budgetLevel(sp: Pick<ContactSpend, "interest" | "engaged">): BudgetLevel {
  return sp.engaged ? 3 : sp.interest ? 2 : 1;
}
const LEVEL_LABEL: Record<BudgetLevel, string> = { 1: "", 2: ", intérêt exprimé", 3: ", achat engagé" };

/**
 * Décision avant un appel IA. Trois niveaux, tous plafonnés : contact ordinaire (15 appels, 0,03 $), intérêt réel
 * (× 2 : 30 appels, 0,06 $), achat engagé (× 3 : 45 appels, 0,09 $). Un client qui a payé n'a pas de limite (livraison, support).
 */
export function budgetDecision(p: ProfitSettings, sp: ContactSpend): BudgetVerdict {
  const level = budgetLevel(sp);
  const k = levelFactor(p, level);
  const calls = (f: number) => (p.maxCalls === null || p.maxCalls <= 0 ? null : Math.round(p.maxCalls * f));
  const limitCalls = calls(k);
  const limitUsd = p.maxUsd === null || p.maxUsd <= 0 ? null : Math.round(p.maxUsd * k * 1e6) / 1e6;
  const interestLimitCalls = calls(Math.max(k, p.interestFactor));
  const engagedLimitCalls = calls(levelFactor(p, 3));
  const base = { limitCalls, limitUsd, enforce: p.mode === "on" && !sp.confirmedPurchase && limitCalls !== null, calls: sp.calls, interestLimitCalls, engagedLimitCalls, level };
  const allow: BudgetVerdict = { verdict: "allow", reason: null, ...base };
  if (p.mode === "off" || sp.confirmedPurchase) return allow;
  let reason: string | null = null;
  if (limitCalls !== null && sp.calls >= limitCalls) reason = `${sp.calls} appels IA sans achat (limite ${limitCalls}${LEVEL_LABEL[level]})`;
  else if (limitUsd !== null && sp.usd !== null && sp.usd >= limitUsd) reason = `coût IA ${sp.usd.toFixed(4)} $ sans achat (limite ${limitUsd} $${LEVEL_LABEL[level]})`;
  if (!reason) return allow;
  return { verdict: p.mode === "on" ? "suspend" : "simulate", reason: `Budget IA par contact atteint : ${reason}`, ...base };
}

/** Intentions qui engagent un achat (niveau 3) : demande explicite d'acheter ou paiement qui échoue. Jamais un compliment,
 *  une réaction positive, une question de prix ou un « j'ai payé » non vérifié. */
const ENGAGED_INTENTS = new Set(["purchase_intent", "payment_problem"]);
export function turnShowsEngagement(intent: string): boolean { return ENGAGED_INTENTS.has(intent); }

/**
 * Achat engagé encore valable : le dernier signal d'engagement (clic, demande d'achat, paiement commencé) est postérieur
 * au dernier refus d'offre, refus commercial ou « ne plus contacter ». Un « non merci » après un clic retire le bonus ;
 * une nouvelle demande d'achat explicite après ce refus le rend.
 */
export function engagementStillValid(lastEngagedAt: string | null | undefined, lastDeclineAt: string | null | undefined): boolean {
  if (!lastEngagedAt) return false;
  if (!lastDeclineAt) return true;
  return Date.parse(lastEngagedAt) > Date.parse(lastDeclineAt);
}
/** Événements qui retirent le bonus d'achat engagé. */
export const DECLINE_EVENT_KINDS = ["declined", "commercial_optout", "do_not_contact"];

/**
 * Intérêt clair dans ce lot (prix, achat) : l'offre exacte part sans appel IA. Quand aucune offre ne peut partir
 * (délai de 24 h, catalogue vide), la réponse du modèle reste plafonnée à la limite « intérêt exprimé » (15 × 2 = 30) :
 * avant ce correctif, ce cas n'avait aucun plafond (« c'est combien ? » répété = appels illimités).
 */
export function interestCap(b: BudgetVerdict | null | undefined, engagedNow = false): { cap: number | null; exceeded: boolean } {
  if (!b?.enforce || b.interestLimitCalls == null) return { cap: null, exceeded: false };
  // Jamais en dessous du niveau déjà acquis : un contact au niveau 3 qui redemande un prix garde ses 45 appels.
  const cap = Math.max(b.limitCalls ?? 0, engagedNow ? b.engagedLimitCalls ?? b.interestLimitCalls : b.interestLimitCalls);
  return { cap, exceeded: (b.calls ?? 0) >= cap };
}

// ---------- Première évocation des offres ----------
export type SoftOfferCtx = {
  contactMessages: number;   // messages reçus de ce contact (total)
  offersPresented: number;   // offres déjà présentées (liens ou Stars), toutes périodes
  softOfferDone: boolean;    // évocation déjà faite pour ce contact (au plus une fois)
  status: string;            // statut commercial persistant
  optout: boolean;           // refus commercial ou ne plus contacter
  declined: boolean;         // refus d'une offre enregistré
  underage: boolean;         // indice de minorité : jamais
  purchased: boolean;        // déjà client : pas de relance
  offersAvailable: boolean;  // au moins un lien de paiement ou une offre active configurée
};

/** Tentatives d'évocation au plus : au-delà, plus jamais, même si le modèle n'a rien mentionné. */
export const SOFT_OFFER_MAX_ATTEMPTS = 3;
/** Évocation épuisée : faite une fois (le texte envoyé mentionne les contenus payants) ou tentée le nombre maximal de fois. */
export function softOfferSpent(attempts: { detail: unknown }[]): boolean {
  return attempts.length >= SOFT_OFFER_MAX_ATTEMPTS || attempts.some((a) => (a.detail as { mentioned?: unknown } | null)?.mentioned === true);
}

/** Vrai si, sur ce tour, l'assistante peut mentionner une fois qu'elle a des contenus payants (sans prix ni lien). */
export function softOfferDue(p: ProfitSettings, c: SoftOfferCtx): boolean {
  if (!p.softOfferEnabled || c.softOfferDone || c.offersPresented > 0) return false;
  if (c.optout || c.declined || c.underage || c.purchased || !c.offersAvailable) return false;
  if (!["ACTIVE", "INTERESTED"].includes(c.status)) return false;
  return c.contactMessages >= p.softOfferAfter;
}

/**
 * Offre proposée d'elle-même : une seule fois par contact, au moment de l'évocation (même seuil de messages), pour savoir
 * tôt si le contact achètera, au lieu d'épuiser son budget IA en bavardage. Seulement si le propriétaire l'a activée,
 * si une offre Stars est en vente, et jamais après un refus, un achat, une demande d'arrêt ou un indice de minorité.
 */
export function proactiveOfferDue(p: ProfitSettings, c: Omit<SoftOfferCtx, "softOfferDone" | "offersAvailable"> & { starsAvailable: boolean }): boolean {
  if (!p.proactiveOffer || !c.starsAvailable || c.offersPresented > 0) return false;
  if (c.optout || c.declined || c.underage || c.purchased) return false;
  if (!["ACTIVE", "INTERESTED"].includes(c.status)) return false;
  return c.contactMessages >= p.softOfferAfter;
}

/**
 * Évocation unique, déterministe : une courte phrase fixe ajoutée à la réponse, qui ne nomme que ce qui existe.
 * En production, la consigne donnée au modèle n'a produit aucune évocation sur 15 tentatives (le modèle l'ignorait) ;
 * le plafond de 15 appels arrivait donc avant toute proposition. null : rien à proposer.
 */
export function softOfferLine(kinds: string[], recentAi: string[] = []): string | null {
  const photo = kinds.includes("photo"), video = kinds.includes("video");
  const what = photo && video ? "des photos et des vidéos exclusives" : video ? "des vidéos exclusives" : photo || kinds.includes("pack") ? "des photos exclusives" : null;
  if (!what) return null;
  const lines = [
    `Au fait, j'ai aussi ${what} si t'es curieux 🤭`,
    `Si un jour t'es curieux, j'ai aussi ${what} 😏`,
    `Petit secret : j'ai aussi ${what}, si ça te tente 🤭`,
  ];
  const seen = recentAi.map((x) => x.toLowerCase());
  return lines.find((l) => !seen.some((x) => x.includes(l.toLowerCase().slice(0, 30)))) ?? lines[0];
}

/** Ajoute la phrase d'évocation à la fin de la réponse, sans dépasser le nombre d'emojis autorisé. */
export function appendSoftOffer(text: string, line: string, maxEmojis = 1): string {
  const EMOJI = /\p{Extended_Pictographic}️?/gu;
  const used = (text.match(EMOJI) ?? []).length;
  const l = used >= maxEmojis ? line.replace(EMOJI, "").replace(/\s+$/, "") : line;
  const t = text.trim();
  const ends = /[.!?…]$/u.test(t) || /\p{Extended_Pictographic}️?$/u.test(t);
  return `${t}${ends ? "" : "."} ${l}`.trim();
}

/** Consigne donnée au modèle pour l'évocation unique : naturelle, sans prix, sans lien, sans pression. */
export const SOFT_OFFER_GUIDANCE =
  "Si ça s'intègre naturellement à ta réponse, ajoute UNE courte phrase, à la fin, pour dire que tu proposes aussi des contenus exclusifs payants s'il est curieux, en ne nommant que ce qui existe dans le catalogue actif (par exemple des photos exclusives si tu n'as que des photos). " +
  "Aucun prix, aucun lien, aucune liste, aucune insistance, aucun argument affectif (solitude, relation, culpabilité, urgence). " +
  "S'il demande les tarifs, le système lui donnera les offres exactes.";

/** La réponse envoyée évoque-t-elle bien les contenus payants ? (contrôle a posteriori, sans appel IA) */
export function mentionsPaidContent(text: string): boolean {
  const t = String(text ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  return /\b(?:exclusi(?:f|fs|ve|ves|vite)|contenus? (?:prive|perso|payant|special)|payant(?:e|s|es)?|pack|offres?)\b/.test(t);
}
