// Clôture « À examiner » : quand le budget IA d'un contact est atteint, la discussion ne s'arrête plus sur un message
// resté sans réponse. UN message de fin, fixe (aucun appel NoTrack), envoyé juste avant la suspension, une seule fois.
// « Pas payé » n'arrive jamais ici : ce contact est suspendu avant tout calcul de budget et le moteur ne tourne plus.
// Jamais de promesse de retour ni de disponibilité future, jamais de contenu commercial.
// Pas de clôture : demande de prix ou d'achat (le parcours commercial déterministe existant s'applique), commande en
// cours, « ne plus contacter », humain attendu, indice de minorité, mode validation, ou fin déjà dite.
import { budgetOfferRequest } from "./budget_offer.ts";
import type { CommercialState } from "./commercial.ts";

export const BUDGET_CLOSINGS = [
  "Je vais devoir te laisser, merci pour ce moment 😊",
  "Je dois filer, c'était sympa de discuter avec toi 😊",
  "Je te laisse, merci pour la discussion 😊",
];

// Fin de conversation déjà dite par l'IA : pas de seconde formule d'au revoir.
const CLOSING_SAID = /\b(je (vais |dois )?(devoir )?te laiss|je dois (filer|y aller|partir|te laisser)|bonne (nuit|soirée|soiree|journée|journee)|à (plus|bientôt|bientot|demain|tout à l'heure)|a\+|bisous)/i;

export function alreadyClosing(lastAi: string | null | undefined): boolean {
  return !!lastAi && CLOSING_SAID.test(lastAi);
}

export type BudgetClosingInput = {
  mode: "auto" | "validation";
  batchText: string;
  lastAi: string | null;
  commercial?: CommercialState;
  offerPending?: boolean;
  starsOfferPlanned?: boolean;
  handoffOpen: boolean;
  underageHistory: boolean;
  refusalScope?: "offer" | "commercial" | "all" | null;
  /** Intérêt d'achat clair dans ce lot (calculé par le moteur) : le parcours commercial existant s'applique. */
  purchaseInterest?: boolean;
};

/** Décision stricte : la première raison de silence l'emporte. */
export function budgetClosingEligibility(c: BudgetClosingInput): { ok: boolean; reason: string } {
  const no = (reason: string) => ({ ok: false, reason });
  if (c.mode !== "auto") return no(`mode ${c.mode} : aucun envoi automatique`);
  if (c.commercial?.doNotContact || c.refusalScope === "all") return no("ne plus contacter");
  if (c.commercial?.status === "DO_NOT_CONTACT") return no("statut DO_NOT_CONTACT");
  if (c.handoffOpen) return no("intervention humaine attendue");
  if (c.underageHistory) return no("indice de minorité");
  if (c.starsOfferPlanned || c.purchaseInterest || budgetOfferRequest(c.batchText)) return no("demande commerciale : parcours d'offre existant");
  if (c.offerPending) return no("commande ou offre en cours : le propriétaire reprend");
  if (alreadyClosing(c.lastAi)) return no("fin de discussion déjà dite");
  return { ok: true, reason: "budget atteint : message de clôture" };
}

export function pickBudgetClosing(recentAi: string[]): string {
  return BUDGET_CLOSINGS.find((t) => !recentAi.some((x) => x.includes(t))) ?? BUDGET_CLOSINGS[0];
}
