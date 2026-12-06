// Exception commerciale « À examiner » : un contact suspendu UNIQUEMENT pour budget qui demande explicitement un tarif
// ou un produit existant peut recevoir UNE offre exacte du catalogue, construite sans appel IA (aucun coût NoTrack).
// L'IA reste suspendue, la catégorie « À examiner » est conservée et le propriétaire est prévenu.
// Jamais pour « Pas payé », une suspension manuelle, une IA arrêtée, « ne plus contacter » ou un refus de sollicitation.
import { classifyNoPay } from "./nopay.ts";
import { classifyIntent, COMMERCIAL_INTENTS, type IntentResult } from "./v4.ts";

/** Demande explicite de tarif ou de produit (jamais un refus) : l'intention commerciale typée, sinon null. */
export function budgetOfferRequest(text: string): IntentResult | null {
  const t = String(text ?? "").trim();
  if (!t) return null;
  if (classifyNoPay(t, { offerPending: true }).suspend) return null;
  const intent = classifyIntent(t);
  return COMMERCIAL_INTENTS.includes(intent.intent) && intent.confidence >= 0.75 ? intent : null;
}

export type BudgetOfferChat = {
  ai_suspended: boolean;
  ai_suspended_source: string | null;
  ai_stopped?: boolean | null;
  do_not_contact?: boolean | null;
  commercial_optout?: boolean | null;
  contact_status?: string | null;
};
export type BudgetOfferContext = {
  /** Mode de réponse sans tenir compte de la suspension : l'exception n'envoie rien en observation ni en validation. */
  baseMode: string;
  /** Offre exacte déjà envoyée pendant cette suspension (une seule par suspension). */
  alreadySentThisSuspension: boolean;
  /** Offre du catalogue présentée depuis la suspension, ou depuis moins de 24 h. */
  offerPresentedRecently: boolean;
  /** Refus d'offre enregistré (30 derniers jours) ou étape « declined ». */
  declined: boolean;
  /** Indice de minorité dans l'historique. */
  underageSignal: boolean;
};
const REFUSED = ["NOT_PAID", "OFFER_DECLINED", "COMMERCIAL_OPTOUT", "DO_NOT_CONTACT"];

/** Décision stricte : la première raison de refus l'emporte. */
export function budgetOfferEligibility(chat: BudgetOfferChat, c: BudgetOfferContext): { ok: boolean; reason: string } {
  const no = (reason: string) => ({ ok: false, reason });
  if (!chat.ai_suspended || chat.ai_suspended_source !== "budget") return no("pas une suspension pour budget");
  if (chat.ai_stopped) return no("IA arrêtée pour ce contact");
  if (chat.do_not_contact) return no("ne plus contacter");
  if (chat.commercial_optout) return no("refus des sollicitations");
  if (REFUSED.includes(String(chat.contact_status ?? ""))) return no(`statut ${chat.contact_status}`);
  if (c.baseMode !== "auto") return no(`mode ${c.baseMode} : aucun envoi automatique`);
  if (c.underageSignal) return no("indice de minorité");
  if (c.declined) return no("offre refusée précédemment");
  if (c.alreadySentThisSuspension) return no("offre exacte déjà envoyée pendant cette suspension");
  if (c.offerPresentedRecently) return no("offre équivalente déjà présentée");
  return { ok: true, reason: "demande explicite pendant « À examiner »" };
}

/** Clé d'unicité : une seule offre par épisode de suspension, même avec deux exécutions simultanées du worker. */
export function budgetOfferOperationId(chatId: number, suspendedAt: string | null): string {
  return `budget_offer:${chatId}:${suspendedAt ?? "none"}`.slice(0, 200);
}
