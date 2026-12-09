// Contexte commercial d'une réponse courte : Elyna vient d'évoquer ses contenus EXCLUSIFS (payants) et le contact répond
// « oui », « vas-y », « je veux les voir » ou « comment payer ». Pris seul, ce message ressemble à du bavardage ou à une
// demande de photo gratuite ; dans ce contexte, c'est une demande commerciale (production, 7–9 déc. : une preview gratuite
// ou « Oui, c'est ça. » au lieu de l'offre). Accepter une preview GRATUITE reste une demande de photo gratuite.

const norm = (t: string) => String(t ?? "").replace(/[’`]/g, "'").toLowerCase().replace(/\s+/g, " ").trim();

/** Le message d'Elyna évoque des contenus exclusifs ou privés (phrase d'évocation, réponse du modèle). */
export function mentionsExclusive(aiText: string): boolean {
  const t = norm(aiText);
  if (!t || /^\[(?:offre|photo|aperçu)/u.test(t)) return false; // l'offre elle-même ou un média : autre parcours
  return /(?<!\p{L})(?:photos?|vid[ée]os?|contenus?|selfies?)(?: \p{L}+)? (?:exclusi\p{L}*|priv[ée]\p{L}*|intimes?)(?!\p{L})/u.test(t)
    || /(?<!\p{L})(?:exclusivit\p{L}*|contenu exclusif)(?!\p{L})/u.test(t);
}

const REFUSAL = /(?<!\p{L})(?:non|nan|nope|bof|pas (?:maintenant|envie|int[ée]ress\p{L}*|pour (?:moi|l'instant)|besoin|d'argent|de sous)|non merci|sans fa[çc]on|plus tard|j'ach[eè]te pas|je (?:ne )?paie? pas|je (?:ne )?paye pas|c'est payant)(?!\p{L})/u;
const YES = /^(?:(?:oh|ah|ha|hm+|bah|alors|bon|mais) )?(?:oui|ouais|ouep|yes|yep|ok(?:ay)?|d'accord|dac|vas[- ]?y|carr[ée]ment|grave|avec (?:grand )?plaisir|je veux bien|volontiers|go|bien s[uû]r|pourquoi pas|je suis (?:tr[eè]s )?curieux|curieux)(?!\p{L})/u;
const SEE = /(?<!\p{L})(?:je (?:veux|voudrais|v(?:eu|eux)|souhaite)|j'(?:aimerais|veux|esp[eè]re)|montre|envoie|fais voir)(?: \p{L}+){0,3} (?:voir|avoir|recevoir|les|la|moi|[çc]a)(?!\p{L})/u;
const PAY = /(?<!\p{L})(?:comment (?:on |je |tu |j'|faut[- ]il )?(?:pa(?:ie|ye|yer)|ach[eè]t\p{L}*|fai[st]? ?on|les avoir|d[ée]bloqu\p{L}*)|pour (?:payer|acheter|les avoir)|je (?:paie|paye|ach[eè]te) comment|c'est combien|combien (?:[çc]a co[uû]te|c'est)|quel (?:prix|tarif)|c'est quoi le prix)(?!\p{L})/u;

/** Réponse du contact qui accepte ou demande les contenus évoqués (ou comment les payer), sans refus. */
export function asksForExclusive(texts: string[]): boolean {
  const t = norm(texts.join(" "));
  if (!t || t.length > 140) return false;
  if (REFUSAL.test(t)) return false;
  return YES.test(t) || SEE.test(t) || PAY.test(t);
}

export type ExclusiveContext = {
  lastOutRole: string | null; lastOutText: string | null; batch: string[];
  optout: boolean; doNotContact: boolean; declined: boolean; offerPending: boolean; underage: boolean;
};

/** Vrai seulement si la demande est commerciale dans son contexte et qu'aucun refus ne l'interdit. */
export function exclusiveAcceptance(c: ExclusiveContext): boolean {
  if (c.optout || c.doNotContact || c.declined || c.offerPending || c.underage) return false;
  if (c.lastOutRole !== "ai" || !c.lastOutText || !mentionsExclusive(c.lastOutText)) return false;
  return asksForExclusive(c.batch);
}
