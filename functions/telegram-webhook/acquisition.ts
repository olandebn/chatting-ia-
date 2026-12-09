// Attribution de provenance : uniquement si le message du contact contient la phrase pré-remplie d'un lien suivi.
// Aucune déduction à partir du prénom, de la langue, de l'orthographe ou de l'heure : sinon « inconnue ».

export type AcqLink = { id: number; prefill: string | null; active: boolean };

const norm = (t: string) => String(t ?? "").normalize("NFC").replace(/[’`]/g, "'").toLowerCase().replace(/\s+/g, " ").trim();

export function matchAcquisition(text: string, links: AcqLink[]): number | null {
  const t = norm(text);
  if (!t) return null;
  const hits = links.filter((l) => l.active && l.prefill && norm(l.prefill).length >= 6 && t.includes(norm(l.prefill)));
  return hits.length === 1 ? hits[0].id : null; // ambiguïté → aucune attribution
}
