// Qualité IA — minimisation des données personnelles (pur, testable).
// Les preuves enregistrées ne contiennent qu'un court extrait masqué : jamais de lien, d'adresse, de numéro,
// de pseudo ni le nom affiché du contact. Les identifiants techniques (message, réponse) permettent de retrouver
// le texte complet dans la conversation, derrière les droits du propriétaire.

export const EXCERPT_MAX = 140;

const URL_RE = /\bhttps?:\/\/\S+|\bt\.me\/\S+|\bwww\.\S+/giu;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.]+/gu;
const PHONE_RE = /(?:\+?\d[\d .-]{7,}\d)/gu;
const HANDLE_RE = /(^|[\s(])@[\w.]{3,}/gu;
const CARD_RE = /\b(?:\d[ -]?){13,19}\b/gu;

/** Mots du nom affiché (≥ 3 lettres) remplacés par « [prénom] ». */
function nameWords(title: string | null | undefined): string[] {
  return String(title ?? "").split(/[^\p{L}'-]+/u).map((w) => w.trim()).filter((w) => w.length >= 3);
}

function escapeRe(s: string): string { return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }

/** Extrait court et masqué d'un message (preuve d'une anomalie). */
export function minimise(text: string | null | undefined, title?: string | null, max = EXCERPT_MAX): string {
  let t = String(text ?? "").replace(/\s+/g, " ").trim();
  t = t.replace(URL_RE, "[lien]").replace(EMAIL_RE, "[adresse]").replace(CARD_RE, "[numéro]").replace(PHONE_RE, "[numéro]")
    .replace(HANDLE_RE, "$1[pseudo]");
  for (const w of nameWords(title)) t = t.replace(new RegExp(`(?<![\\p{L}])${escapeRe(w)}(?![\\p{L}])`, "giu"), "[prénom]");
  if (t.length > max) t = t.slice(0, max - 1).trimEnd() + "…";
  return t;
}

/** Vrai si un texte contient encore une donnée qu'on ne doit pas stocker dans une preuve. */
export function leaksPersonalData(text: string): boolean {
  return new RegExp(URL_RE.source, "iu").test(text) || new RegExp(EMAIL_RE.source, "u").test(text) ||
    new RegExp(PHONE_RE.source, "u").test(text) || /(^|[\s(])@[\w.]{3,}/u.test(text);
}
