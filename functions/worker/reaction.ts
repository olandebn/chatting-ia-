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

// ---------- Fin de conversation ----------
// Boucle réelle : « Merci » → « Prends soin de toi » → « Merci t'es adorable » → « Merci à toi » → « Avec plaisir »
// → « À bientôt » → « Merci ça fait plaisir » → « C'est tout pour moi » → « À tout à l'heure »… 15 appels en quelques
// minutes, puis « À examiner ». Une fois qu'Elyna a dit au revoir, une politesse du contact n'appelle plus de réponse.

/** Formule d'au revoir dans un message d'Elyna. */
const CLOSING = /(?:prends? soin de toi|(?<!\p{L})[àa] (?:bient[ôo]t|tr[eè]s vite|tout [àa] l['’]heure|tout de suite|plus(?: tard)?|demain|toute|ce soir|tant[ôo]t)|bonne (?:nuit|soir[ée]e|journ[ée]e|fin de journ[ée]e|semaine)|dors bien|douce nuit|fais de beaux r[êe]ves|profites? bien|on se reparle|va dormir|je te laisse)/iu;
export function isClosingText(text: string): boolean { return CLOSING.test(String(text ?? "")); }

/** Politesses, affection et au revoir, retirés pour voir s'il reste un vrai contenu. */
const COURTESY = new RegExp(String.raw`(?<![\p{L}'])(?:merci(?: d'avance)?(?: pour (?:ta|ta grande) gentillesse| pour tout| beaucoup| bien)?|(?:[çcs]a|sa) (?:me )?fait (?:trop )?plaisir|avec plaisir|de rien|(?:gros )?bisous?|je t'aime(?: tr[eè]s fort| fort| aussi)?|moi aussi|toi aussi|pareil(?: pour toi)?|[àa] (?:demain|plus(?: tard)?|bient[ôo]t|tant[ôo]t|toute|tout [àa] l'heure|tout de suite|ce soir|la prochaine)|a\+|bonne (?:nuit|soir[ée]e|journ[ée]e|fin de journ[ée]e|semaine)(?: [àa] toi)?|dors bien|fai[st]? (?:de )?(?:beaux|bons?) r[êe]ves?|prends soin de toi|sois sage|au revoir|bye|ciao|ok|okay|oui|ouais|d'?accord|ça marche|je te (?:reviens|fais signe|recontacte|[ée]cris)(?: (?:le soir|plus tard|tout [àa] l'heure|demain|ce soir))?|on se (?:parle|reparle)(?: plus tard| demain)?|t'?es adorable|tu es adorable|tes adorable|t'?es (?:trop )?gentille?|tu es (?:trop )?gentille?|t'?es un amour|adorable|beaut[ée]|ma belle|mon ange|mon c(?:oeu|œu)r|mon amour|ma ch[ée]rie|ch[ée]rie?|b[ée]b[ée]|bb|ma puce|je suis l[àa](?: pour toi)?|ma|mon|petite?|toi|et|au|aussi|alors|tr[eè]s|trop|fort|si|tu|es|en ligne)(?![\p{L}'])`, "giu");
/** Mots qui signalent une vraie question ou une demande : jamais pris pour une politesse. */
// Inclut les questions sans « ? » (« tu vas où », « bb tu es là »), les salutations (le contact revient : on répond)
// et le « oui vas-y » qui accepte une proposition.
const REQUEST = /(?:\?|(?<!\p{L})(?:quoi|comment|pourquoi|quand|combien|quel(?:le)?s?|est-ce|o[uù] (?:es|t'es|tu)|o[uù]\s*$|dis[- ]moi|die moi|raconte|envoie|montre|photo|vid[ée]o|pack|prix|payer|acheter|lien|veux|voudrais|peux|pourrais|insta|whats|snap|appel|vas[- ]y|d[ée]j[àa]|tu (?:as|es|vas|fais|pars|viens|dors|est|[ée]tais|aimes|manges|bosses|travailles|rentres|sors|habites)|t'es (?:o[uù]|l[àa]|dispo|r[ée]veill[ée]e?|toujours)|cc|coucou|bonjour|bonsoir|salut|slt|bjr|hello|hey|re)(?!\p{L}))/iu;

/** Message de pure politesse ou d'au revoir (sans question ni demande), au plus deux petits mots en plus. */
export function isCourtesyOnly(text: string): boolean {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 90 || REQUEST.test(raw)) return false;
  if (isReactionOnly(raw)) return true;
  const t = raw.toLowerCase().replace(/[’`]/g, "'").replace(/[^\p{L}\p{N}'+\s]/gu, " ").replace(/\s+/g, " ").trim();
  const left = t.replace(COURTESY, " ").replace(/\s+/g, " ").trim();
  if (left === t) return false; // aucune politesse reconnue
  const words = left ? left.split(" ") : [];
  return words.length <= 2 && words.every((w) => w.length <= 6);
}

export type NoReplyReason = "reaction_only" | "closing_courtesy";

/**
 * Aucune réponse nécessaire (aucun appel IA) :
 *  - reaction_only : tout le lot n'est que réaction, et le dernier message d'Elyna n'a pas de question
 *    (une question appelle une réponse : « oui » y répond) ;
 *  - closing_courtesy : Elyna a déjà dit au revoir, et le contact ne répond que par des politesses.
 * Jamais après une photo, une offre ou un message du propriétaire, jamais au premier échange.
 */
export function reactionNeedsNoReply(batch: string[], lastOut: OutMsg | undefined, opts: { offerPending?: boolean } = {}): NoReplyReason | null {
  if (!batch.length || !lastOut || lastOut.role !== "ai" || opts.offerPending) return null;
  const t = String(lastOut.text ?? "").trim();
  if (!t || /^\[/.test(t)) return null;
  if (!t.includes("?") && batch.every(isReactionOnly)) return "reaction_only";
  // L'au revoir doit clore le message : après « Bonne nuit… tu viens demain ? », « oui » répond à la question.
  if (isClosingText(t.slice(t.lastIndexOf("?") + 1)) && batch.every(isCourtesyOnly)) return "closing_courtesy";
  return null;
}

/** Le contact annonce qu'il part ou dit au revoir : seule situation où Elyna peut finir par une formule d'au revoir. */
const LEAVING = /(?:bonne (?:nuit|soir[ée]e|journ[ée]e)|(?<!\p{L})[àa] (?:demain|plus|bient[ôo]t|tout [àa] l['’]heure|toute|tant[ôo]t)|a\+|je (?:vais|dois) (?:y aller|dormir|me coucher|bosser|travailler|partir|filer|te laisser)|je (?:pars|file|te laisse|me couche|suis au (?:travail|boulot))|au (?:travail|boulot|lit)|dodo|dors bien|beaux r[êe]ves|fatigu[ée]e?|bye|ciao|au revoir|je te (?:reviens|fais signe|recontacte))/iu;

const SEG = /(?<=[.!?…])\s+|(?<=\p{Extended_Pictographic}️?)\s+(?=\p{L})/u;

/**
 * Retire la formule d'au revoir ajoutée en fin de réponse quand le contact ne part pas (« De rien mon chou ❤️
 * À tout à l'heure » → « De rien mon chou ❤️ »). En production, ces au revoir non sollicités relançaient la boucle
 * de politesses. Rien n'est retiré si la réponse ne contient que cela ou si le contact dit lui-même au revoir.
 */
export function stripUnpromptedClosing(text: string, contactTexts: string[]): string {
  if (!text || contactTexts.some((c) => LEAVING.test(c))) return text;
  const parts = text.trim().split(SEG);
  while (parts.length > 1) {
    const last = parts[parts.length - 1];
    const words = last.replace(/[^\p{L}\p{N}'\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
    if (!isClosingText(last) || last.includes("?") || words.length > 6) break;
    parts.pop();
  }
  return parts.join(" ").trim();
}

/**
 * Pas une question à chaque message : si les deux dernières réponses d'Elyna posaient déjà une question, la question
 * finale de cette réponse est retirée (s'il reste au moins trois mots). En production : 28 % des réponses avec une
 * question, 258 réponses en 7 jours étaient la troisième question d'affilée.
 */
export function trimSystematicQuestion(text: string, recentAiNewestFirst: string[]): string {
  if (!text || !text.includes("?")) return text;
  const [a, b] = recentAiNewestFirst;
  if (!a?.includes("?") || !b?.includes("?")) return text;
  const parts = text.trim().split(SEG);
  const kept = [...parts];
  while (kept.length && (kept[kept.length - 1].includes("?") || !/\p{L}/u.test(kept[kept.length - 1]))) kept.pop();
  const rest = kept.join(" ").trim();
  const words = rest.replace(/[^\p{L}\p{N}'\s]/gu, " ").trim().split(/\s+/).filter(Boolean);
  // La question doit être en fin de réponse : une question au milieu (réponse à une question du contact) reste.
  if (words.length < 3 || kept.some((p) => p.includes("?"))) return text;
  return rest;
}
