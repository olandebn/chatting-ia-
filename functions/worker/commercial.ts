// Relais IA V4 — respect des refus commerciaux et statuts clients (logique pure, testable).
// Principe : un refus n'est jamais discuté. « Trop cher » ferme l'offre concernée ; un refus général d'acheter
// coupe toute sollicitation jusqu'à une nouvelle demande explicite ; « ne me contacte plus » coupe tout envoi automatique.
import { normalizeFr } from "./understand.ts";

// \b ne gère pas les lettres accentuées en JS : frontières Unicode explicites.
const UB = String.raw`(?:(?<![\p{L}\p{N}])(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}])(?![\p{L}\p{N}]))`;
const U = (r: RegExp) => new RegExp(r.source.replaceAll(String.raw`\b`, UB), "iu");
// On teste le texte brut (minuscules) et sa version normalisée (français SMS).
const forms = (text: string) => { const raw = String(text || "").toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim(); return [raw, normalizeFr(text)]; };
const has = (r: RegExp, text: string) => forms(text).some((t) => r.test(t));

export type ContactStatus = "ACTIVE" | "INTERESTED" | "OFFER_SENT" | "OFFER_DECLINED" | "COMMERCIAL_OPTOUT" | "CUSTOMER" | "DO_NOT_CONTACT";

export type Refusal = { scope: "offer" | "commercial" | "all"; kind: string } | null;

// Demande de ne plus être contacté du tout.
const DNC = U(/\b(?:ne (?:me |m')(?:contacte|recontacte|parle|envoie|envoyer) plus|(?:arr[eê]te|stop)(?:s|z)? (?:de )?(?:me )?(?:contacter|m[' ]?[ée]crire|m[' ]?envoyer|les messages|tes messages)|ne m[' ]?[ée]cri[st]? plus|laisse[sz]?[- ]moi tranquille|fiche[- ]moi la paix|d[ée]sabonne|unsubscribe|leave me alone|stop messaging|don'?t (?:contact|text|message) me)\b/);
// Refus général d'acheter : toutes les sollicitations s'arrêtent.
const NO_BUY = U(/\b(?:je (?:ne )?(?:veux|vais) pas (?:payer|acheter|d[ée]penser)|je (?:ne )?(?:paie|paye|payerai|ach[eè]te|ach[eè]terai) (?:pas|rien|jamais)|je n[' ]?ach[eè]te (?:pas|rien|jamais)|(?:j[' ]?ai|jai|j ai) (?:pas|plus|aucun) (?:d[' ]?argent|de thunes?|de sous|les moyens|de budget)|pas d[' ]?argent|pas les moyens|fauch[ée]e?|pas de paiement|laisse tomber|(?:je suis )?pas int[ée]ress[ée]e?|(?:ça|ca|sa) m[' ]?int[ée]resse pas|j[' ]?en veux pas|no thanks|not interested|i won'?t pay|no money)\b/);
// Refus de prix : l'offre concernée est fermée.
const TOO_EXPENSIVE = U(/\b(?:trop cher|c[' ]?est cher|hors de prix|abus[ée]|pas ce prix|too expensive)\b/);
// « non merci » seul : refus de l'offre présentée (pas d'opt-out global sans autre signal).
const PLAIN_NO = U(/^(?:non|nan|nn|no)(?:\s+merci)?[\s!.🙂😊🙏]*$|\bnon merci\b/);

export function detectDoNotContact(text: string): boolean { return has(DNC, text); }

/** Refus commercial dans un lot de messages. offerPending : une offre vient d'être présentée. */
export function detectRefusal(text: string, offerPending: boolean): Refusal {
  if (has(DNC, text)) return { scope: "all", kind: "do_not_contact" };
  if (has(NO_BUY, text)) return { scope: "commercial", kind: /argent|thune|sous|moyens|budget|fauch|money/i.test(text) ? "no_money" : "no_buy" };
  if (has(TOO_EXPENSIVE, text)) return { scope: "offer", kind: "too_expensive" };
  if (offerPending && has(PLAIN_NO, text)) return { scope: "offer", kind: "no_thanks" };
  return null;
}

// Simple accusé de lecture (« ok », « merci », 👍) : n'appelle aucune réponse après une demande d'arrêt.
const ACK = /^(?:ok(?:ay)?|d'?accord|dac|merci|thanks|ça marche|ca marche|super|cool|top|bye|ciao|👍|🙏|👌|❤️|😊|🙂|[\s,.!])+$/u;
export function isAckOnly(text: string): boolean { return forms(text)[0].length > 0 && ACK.test(forms(text)[0]); }

// Courtes réponses déterministes à un refus : aucune génération IA, aucune insistance.
export const REFUSAL_ACKS: Record<string, string[]> = {
  offer: ["Pas de souci 🙂", "Aucun souci, c'est noté.", "D'accord, pas de problème."],
  commercial: ["Pas de souci, je ne te propose plus rien 🙂", "C'est noté, aucune proposition de ma part.", "D'accord, aucun souci."],
  all: ["Pas de souci, je ne t'écris plus. Prends soin de toi."],
};
export function refusalAck(scope: keyof typeof REFUSAL_ACKS, recentAi: string[]): string {
  const list = REFUSAL_ACKS[scope];
  return list.find((t) => !recentAi.includes(t)) ?? list[0];
}

export type CommercialState = {
  status: ContactStatus;
  optout: boolean;              // plus aucune sollicitation commerciale
  doNotContact: boolean;        // plus aucun message automatique non sollicité
  declinedOfferIds: number[];   // offres refusées (trop cher, non merci)
};

/** Une offre peut-elle être présentée ? Seulement sur demande explicite, et un refus est respecté. */
export function offerAllowed(c: CommercialState, explicitRequest: boolean, offerId: number | null): { ok: boolean; reason: string } {
  if (!explicitRequest) return { ok: false, reason: "Aucune demande explicite : pas de proposition non sollicitée" };
  if (offerId !== null && c.declinedOfferIds.includes(offerId) && !c.optout) return { ok: false, reason: "Offre déjà refusée par ce contact" };
  return { ok: true, reason: "Demande explicite du contact" };
}

/** Transition de statut. Retourne null si rien ne change. */
export function nextStatus(cur: ContactStatus, ev: "explicit_interest" | "offer_sent" | "offer_declined" | "commercial_optout" | "do_not_contact" | "purchase" | "optin"): ContactStatus | null {
  const to: ContactStatus = (() => {
    switch (ev) {
      case "do_not_contact": return "DO_NOT_CONTACT";
      case "purchase": return cur === "DO_NOT_CONTACT" ? cur : "CUSTOMER";
      case "commercial_optout": return cur === "DO_NOT_CONTACT" ? cur : "COMMERCIAL_OPTOUT";
      case "offer_declined": return ["DO_NOT_CONTACT", "COMMERCIAL_OPTOUT"].includes(cur) ? cur : "OFFER_DECLINED";
      case "offer_sent": return ["DO_NOT_CONTACT", "COMMERCIAL_OPTOUT", "CUSTOMER"].includes(cur) ? cur : "OFFER_SENT";
      case "explicit_interest": return cur === "DO_NOT_CONTACT" || cur === "CUSTOMER" ? cur : "INTERESTED";
      case "optin": return cur === "DO_NOT_CONTACT" ? cur : "INTERESTED";
    }
  })();
  return to === cur ? null : to;
}
