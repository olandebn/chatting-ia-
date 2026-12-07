// Relais IA V6 — messages de pure réaction (« 🥰 », « ok », « merci », « mdr », « d'accord avec plaisir »).
//
// En production, 13 % des appels NoTrack répondaient à un message de ce type, souvent en boucle d'au revoir
// (« À bientôt » → « Avec plaisir » → « À tout à l'heure » → « D'accord 😘 » …). Une personne réelle ne répond pas
// à chaque emoji : quand Elyna n'a posé aucune question et n'a rien envoyé d'autre que du texte, on ne répond pas,
// sans appel au modèle. Logique pure, testable.

const TOKENS = [
  "ok", "okay", "okey", "oki", "okk+", "d'?accord", "dac", "daccord", "ca marche", "ça marche",
  "merci", "merci beaucoup", "merci bien", "merci a toi", "merci à toi", "thanks", "thx",
  "cool", "top", "super", "parfait", "genial", "génial", "nickel", "bien", "tres bien", "très bien", "trop bien",
  "oui", "ouais", "ouai", "wi", "yes", "ui", "vu", "pareil", "moi aussi", "toi aussi",
  "mdr+", "lol+", "ptdr+", "x?d+", "ha(?:ha)+h?", "hi(?:hi)+", "he(?:he)+", "a+h+", "o+h+", "ah ok", "ah d'?accord",
  "bisous?", "gros bisous?", "avec plaisir", "(?:[çcs]a|sa) (?:me )?fait plaisir",
  "[àa] plus", "a\\+", "[àa] bient[ôo]t", "[àa] tout [àa] l'heure", "[àa] tant[ôo]t", "[àa] toute", "bye", "ciao",
  // Petits mots affectueux qui accompagnent la réaction (« merci bb », « ok ma belle »).
  "bb", "b[ée]b[ée]", "ch[ée]rie?", "ma belle", "ma ch[ée]rie", "mon c(?:oeur|œur)", "beaut[ée]",
].join("|");
const REACTION = new RegExp(`^(?:${TOKENS})(?:[\\s,]+(?:${TOKENS}))*$`, "u");

function normalize(text: string): string {
  return String(text ?? "").toLowerCase().replace(/[’`]/g, "'")
    .replace(/[^\p{L}\p{N}'+\s]/gu, " ").replace(/\s+/g, " ").trim();
}

/** Vrai si le message n'est qu'une réaction : emojis seuls, ou mots d'accusé de réception, d'accord, de rire ou d'au revoir. */
export function isReactionOnly(text: string): boolean {
  const raw = String(text ?? "").trim();
  if (!raw) return false;
  const t = normalize(raw);
  if (!t) return true; // emojis, ponctuation ou stickers en texte : rien à quoi répondre
  return REACTION.test(t);
}

export type OutMsg = { role: string; text: string };

/**
 * Aucune réponse nécessaire : tout le lot n'est que réaction, et le dernier message sortant est un texte d'Elyna
 * sans question (une question appelle une réponse : « oui » y répond). Jamais après une photo, une offre ou un message
 * du propriétaire, jamais au premier échange.
 */
export function reactionNeedsNoReply(batch: string[], lastOut: OutMsg | undefined, opts: { offerPending?: boolean } = {}): boolean {
  if (!batch.length || !batch.every(isReactionOnly)) return false;
  if (!lastOut || lastOut.role !== "ai" || opts.offerPending) return false;
  const t = String(lastOut.text ?? "").trim();
  if (!t || t.includes("?") || /^\[/.test(t)) return false;
  return true;
}
