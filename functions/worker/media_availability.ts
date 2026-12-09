// Médias dont le fichier a disparu du stockage : jamais proposés automatiquement (ni photo gratuite, ni offre Stars).
// Aucune donnée n'est modifiée : le média reste dans le catalogue, le propriétaire décide.
// Lecture impossible (fonction absente, erreur) → null : comportement inchangé, l'envoi échoue proprement comme avant.

export function missingIds(data: unknown, error: unknown): Set<number> | null {
  if (error || !Array.isArray(data)) return null;
  const ids = data.map((x) => Number(typeof x === "object" && x !== null ? Object.values(x)[0] : x)).filter((n) => Number.isFinite(n));
  return new Set(ids);
}

export function availableMedia<T extends { id?: number | null }>(items: T[], missing: Set<number> | null): T[] {
  if (!missing || !missing.size) return items;
  return items.filter((i) => i.id == null || !missing.has(Number(i.id)));
}

// Une offre Stars dont un fichier manque ne peut pas être livrée après paiement : elle n'est pas présentée.
export function offerDeliverable(offer: { media: { id?: number | null }[] }, missing: Set<number> | null): boolean {
  if (!missing || !missing.size) return true;
  return offer.media.every((m) => m.id == null || !missing.has(Number(m.id)));
}
