// Réservations d'appels IA (ai_usage, outcome « reserved ») : cycle de vie complet, idempotent, testable sans base.
//
// Une réservation est prise AVANT chaque appel facturable, puis se termine toujours dans l'un de ces états :
//   ok        — l'appel a abouti (logUsage remplace la réservation par la ligne de l'appel, coût compris) ;
//   released  — aucun appel abouti : échec du fournisseur (call_failed), rien à envoyer (no_call),
//               comptage impossible (count_failed) ou réservation abandonnée par un worker interrompu (expired) ;
//   refused   — plafond quotidien atteint (daily_cap).
//
// Plafond : une réservation compte tant qu'elle peut encore correspondre à un appel en cours (moins de RESERVATION_TTL_MS).
// Au-delà, le worker qui l'a prise n'existe plus (appel limité à 40 s par fournisseur, deux fournisseurs au plus,
// durée d'exécution d'une fonction bien inférieure à 10 min) : elle ne bloque plus le plafond et le balayage la libère.

export const RESERVATION_TTL_MS = 10 * 60_000;

export type Reservation = { ok: boolean; reason: string | null; retry: boolean; until: string | null; usageId: number | null };

/** Accès minimal à ai_usage. Toutes les écritures sont conditionnelles (outcome = 'reserved') : rejouer une opération ne change rien. */
export interface UsageStore {
  /** Libère les réservations d'un compte plus anciennes que `cutoff` ; renvoie le nombre libéré (null si erreur). */
  sweepExpired(userId: string, cutoff: string): Promise<number | null>;
  /** Insère une réservation ; renvoie son id (null si erreur). */
  insertReserved(row: { user_id: string; chat_id: number | null; reply_id: number | null; provider: string }): Promise<number | null>;
  /** Appels du jour comptés pour le plafond : « ok » + réservations vivantes (créées depuis `liveSince`), id ≤ upTo si fourni. */
  countForCap(userId: string, dayStart: string, liveSince: string, upTo?: number): Promise<number | null>;
  /** Passe une réservation à `outcome` seulement si elle est encore « reserved ». */
  settleIfReserved(id: number, outcome: "released" | "refused", category: string): Promise<void>;
}

export function dayStartUtc(now: number): string {
  const d = new Date(now); d.setUTCHours(0, 0, 0, 0); return d.toISOString();
}

export function liveSince(now: number): string {
  return new Date(now - RESERVATION_TTL_MS).toISOString();
}

/** Plafond par rang : rangs uniques (id croissant), donc sur N réservations simultanées à la limite seules celles de rang ≤ plafond passent. */
export function quotaByRank(rank: number, maxCalls: number | null): { ok: boolean; reason: string | null } {
  if (maxCalls === null || maxCalls < 0) return { ok: true, reason: null };
  return rank <= maxCalls ? { ok: true, reason: null } : { ok: false, reason: `Plafond quotidien atteint : ${maxCalls}/${maxCalls} appels IA` };
}

/** Réservation impossible (télémétrie en panne) : autorisé seulement si le comptage a réussi et laisse 10 % de marge. */
export function quotaWithoutReservation(counted: number | null, maxCalls: number | null): { ok: boolean; reason: string | null; retry: boolean } {
  if (maxCalls === null || maxCalls < 0) return { ok: true, reason: null, retry: false };
  if (counted === null) return { ok: false, reason: "Comptage des appels IA indisponible : réponse différée de quelques minutes", retry: true };
  if (counted < Math.floor(maxCalls * 0.9)) return { ok: true, reason: null, retry: false };
  return { ok: false, reason: `Plafond quotidien presque atteint (${counted}/${maxCalls}) et comptage incertain : réponse différée`, retry: true };
}

/** Réserve un appel : balaie d'abord les réservations abandonnées du compte, puis prend un rang dans la journée. */
export async function reserveCall(
  store: UsageStore,
  p: { userId: string; chatId: number | null; replyId: number | null; provider: string; maxCalls: number | null; now: number },
): Promise<Reservation> {
  const dayStart = dayStartUtc(p.now), live = liveSince(p.now);
  const tomorrow = new Date(new Date(dayStart).getTime() + 864e5).toISOString();
  const soon = new Date(p.now + 5 * 60_000).toISOString();
  const max = p.maxCalls === null ? null : Number(p.maxCalls);
  // Ménage : n'influence pas le plafond (déjà exclu par `live`), garde les statistiques exactes. Un échec ne bloque rien.
  await store.sweepExpired(p.userId, live).catch(() => null);
  const id = await store.insertReserved({ user_id: p.userId, chat_id: p.chatId, reply_id: p.replyId, provider: p.provider }).catch(() => null);
  if (id === null) {
    const counted = await store.countForCap(p.userId, dayStart, live).catch(() => null);
    const d = quotaWithoutReservation(counted, max);
    return { ok: d.ok, reason: d.reason, retry: d.retry, until: d.ok ? null : soon, usageId: null };
  }
  if (max === null || max < 0) return { ok: true, reason: null, retry: false, until: null, usageId: id };
  const rank = await store.countForCap(p.userId, dayStart, live, id).catch(() => null);
  if (rank === null) {
    await store.settleIfReserved(id, "released", "count_failed").catch(() => {});
    return { ok: false, reason: "Comptage des appels IA indisponible : réponse différée de quelques minutes", retry: true, until: soon, usageId: null };
  }
  const d = quotaByRank(rank, max);
  if (!d.ok) {
    await store.settleIfReserved(id, "refused", "daily_cap").catch(() => {});
    return { ok: false, reason: d.reason, retry: false, until: tomorrow, usageId: null };
  }
  return { ok: true, reason: null, retry: false, until: null, usageId: id };
}

/** Fin de vie d'une réservation, appelée dans un `finally` : si l'appel a été journalisé (« ok »), ne fait rien ;
 *  sinon libère la réservation (« call_failed » après une erreur, « no_call » si rien n'a été demandé au fournisseur). */
export async function settleReservation(store: UsageStore, usageId: number | null, failed: boolean): Promise<void> {
  if (!usageId) return;
  await store.settleIfReserved(usageId, "released", failed ? "call_failed" : "no_call").catch(() => {});
}
