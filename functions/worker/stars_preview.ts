// Relais IA V6 — aperçu flouté d'une offre Telegram Stars.
// L'aperçu est fabriqué dans le navigateur du propriétaire (canvas natif, aucune bibliothèque) : la photo est réduite
// à quelques pixels puis agrandie et floutée. Le détail de l'original est détruit, pas seulement masqué.
// Le serveur ne garde qu'une image qui passe ces contrôles ; il n'envoie jamais l'original avant paiement.

/** Côté le plus long d'un aperçu (pixels). */
export const PREVIEW_MAX_SIDE = 640;
export const PREVIEW_MIN_SIDE = 64;
/**
 * Poids maximal. Une image très floue se compresse en quelques Ko ; une photo nette de même taille dépasse
 * nettement cette limite. Ce plafond refuse donc un fichier qui ne serait pas un aperçu flouté.
 */
export const PREVIEW_MAX_BYTES = 24_000;

/** Dimensions d'un JPEG (lecture de l'en-tête SOF), ou null si le fichier n'est pas un JPEG lisible. */
export function jpegSize(b: Uint8Array): { width: number; height: number } | null {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (len < 2) return null;
    // SOF0 à SOF15, sauf DHT (C4), JPG (C8) et DAC (CC).
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
    }
    i += 2 + len;
  }
  return null;
}

/** Contrôle d'un aperçu reçu : null s'il est acceptable, sinon la raison du refus. */
export function previewRejection(b: Uint8Array): string | null {
  if (!b.length) return "Aperçu vide";
  if (b.length > PREVIEW_MAX_BYTES) return "Aperçu trop détaillé : seule une image floutée est acceptée";
  const s = jpegSize(b);
  if (!s) return "Aperçu illisible (JPEG attendu)";
  const max = Math.max(s.width, s.height), min = Math.min(s.width, s.height);
  if (max > PREVIEW_MAX_SIDE || min < PREVIEW_MIN_SIDE) return "Dimensions d'aperçu invalides";
  return null;
}

/** Les photos d'un aperçu : 1 à 10 identifiants entiers distincts. */
export function previewIdsError(ids: unknown): string | null {
  if (!Array.isArray(ids) || !ids.length || ids.length > 10) return "1 à 10 photos";
  if (ids.some((x) => !Number.isInteger(x) || (x as number) < 1)) return "Identifiants de photos invalides";
  if (new Set(ids).size !== ids.length) return "Photos en double";
  return null;
}

export function base64ToBytes(s: string): Uint8Array | null {
  try {
    const bin = atob(s.replace(/^data:image\/jpeg;base64,/, ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}
