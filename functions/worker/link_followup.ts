// Réponse du contact juste après l'envoi des liens Dropp (« oui », « ok envoie », « c'est combien ? », « ça marche comment ? »).
// Cas réel du 22 déc. : lien reçu, cliqué, puis « Ok ton contenu privé » → une photo GRATUITE partait à la place de la vente.
// Ici : phrase fixe et exacte qui ramène aux liens, sans appel IA. Module pur, aucune promesse, aucun prix inventé.

const norm = (t: string) => String(t ?? "").replace(/[’`]/g, "'").toLowerCase().replace(/\s+/g, " ").trim();

/** Le dernier message envoyé contient les liens de vente. */
export function isLinkOffer(text: string | null | undefined): boolean {
  return /\/functions\/v1\/go\?c=|dropp\.fans\/\S/i.test(String(text ?? ""));
}

const NO = /(?<!\p{L})(?:non|nan|nope|pas|plus tard|merci|trop cher|gratuit\p{L}*)(?!\p{L})/u;
const HOW = /(?<!\p{L})(?:(?:comment|comen|cmt) (?:[çc]a marche|on fait|je fais|faire|(?:je |on |tu )?(?:paie|paye|payer|ach[eè]te\p{L}*)|(?:je |on )?(?:l'|la |les )?(?:avoir|voir|d[ée]bloquer|ouvrir))|[çc]a marche comment|je (?:paie|paye|fais) comment|(?:c'est|c) quoi(?: (?:[çc]a|ce lien|le lien|ces liens|dropp))?$)(?!\p{L})/u;
const PRICE = /(?<!\p{L})(?:combien|prix|tarifs?)(?!\p{L})/u;
const GO = /^(?:(?:oh|ah|hm+|bah|bon) )?(?:oui|ouais|ouep|yes|yep|ok(?:ay)?|d'accord|dac|vas[- ]?y|envoie|envoi|montre|carr[ée]ment|grave|je veux bien|volontiers|go|bien s[uû]r|pourquoi pas)(?!\p{L})/u;
const SEE = /(?<!\p{L})(?:(?:je (?:veux|voudrais)|j'aimerais)(?: bien)?(?: (?:les?|la|[çc]a))? voir|fais voir|montre)(?!\p{L})/u;
// « ok et tu fais quoi ce soir » : la personne parle d'autre chose.
const OTHER = /(?<!\p{L})(?:tu (?:fais|vas|viens|habites|vis|es|as)|t'(?:es|as)|toi)(?!\p{L})/u;
const PRIVATE = /(?<!\p{L})(?:conte(?:nu)?s?|photos?|selfies?|trucs?) (?:priv[ée]\p{L}*|exclusi\p{L}*|intimes?)(?!\p{L})/u;

export type LinkFollowUp = "how" | "price" | "accept";

/** null : la réponse parle d'autre chose (ou refuse) → traitement habituel. */
export function linkFollowUp(texts: string[]): LinkFollowUp | null {
  const t = norm(texts.join(" "));
  if (!t || t.length > 80 || NO.test(t)) return null;
  if (PRICE.test(t)) return "price";
  if (HOW.test(t)) return "how";
  if (OTHER.test(t)) return null;
  if ((GO.test(t) && t.split(" ").length <= 4) || PRIVATE.test(t) || (SEE.test(t) && t.split(" ").length <= 7)) return "accept";
  return null;
}

// Vérifié sur la page Dropp : carte bancaire, contenu disponible dès la validation, frais Dropp ajoutés au prix affiché.
export const LINK_FOLLOWUP: Record<LinkFollowUp, string> = {
  accept: "C'est juste au-dessus 😊 Ouvre le lien que tu préfères, et la photo est disponible dès que le paiement est validé.",
  how: "Tu ouvres le lien juste au-dessus et tu paies par carte sur Dropp. La photo est disponible dès que c'est validé 😊 Dropp ajoute juste de petits frais.",
  price: "Les prix sont à côté de chaque lien, juste au-dessus 😊 Dropp ajoute juste de petits frais au moment de payer.",
};
