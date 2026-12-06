// Relais IA V4 — économie de crédits IA (logique pure, testable).
// - Disjoncteur par fournisseur : après une erreur de crédit ou de clé, plus aucun appel pendant un délai croissant
//   (30 min, 1 h, 2 h… plafonné à 6 h). Une seule requête d'essai à l'échéance : jamais de boucle de nouvelles tentatives.
// - Plafonds quotidiens configurables (nombre d'appels, coût estimé) : au-delà, aucune génération.
// - Coût calculé uniquement si un tarif est configuré : aucun tarif inventé.
import type { AiFailure } from "./v4.ts";

export type ProviderState = { open_until: string | null; consecutive_failures: number; last_category: string | null };

/** Le fournisseur peut-il être appelé maintenant ? */
export function circuitAllows(st: ProviderState | null, now: number): { ok: boolean; until: string | null } {
  if (!st?.open_until) return { ok: true, until: null };
  const until = new Date(st.open_until).getTime();
  return until > now ? { ok: false, until: st.open_until } : { ok: true, until: null };
}

// Erreurs qui touchent tous les contacts : on coupe les appels au lieu de réessayer contact par contact.
export const CIRCUIT_FAILURES: AiFailure[] = ["no_credit", "auth"];

/** Nouvel état après un appel. Une erreur de crédit/clé ouvre (ou prolonge) le disjoncteur. */
export function circuitAfter(st: ProviderState | null, result: "ok" | AiFailure, now: number): ProviderState {
  if (result === "ok") return { open_until: null, consecutive_failures: 0, last_category: null };
  if (!CIRCUIT_FAILURES.includes(result)) return { open_until: st?.open_until ?? null, consecutive_failures: st?.consecutive_failures ?? 0, last_category: result };
  const n = (st?.consecutive_failures ?? 0) + 1;
  const minutes = Math.min(360, 30 * 2 ** (n - 1));
  return { open_until: new Date(now + minutes * 60_000).toISOString(), consecutive_failures: n, last_category: result };
}

export type Limits = { maxCalls: number | null; maxUsd: number | null };
export type UsageToday = { calls: number; usd: number | null };

/** Plafond quotidien atteint ? */
export function budgetAllows(u: UsageToday, l: Limits): { ok: boolean; reason: string | null } {
  if (l.maxCalls !== null && l.maxCalls >= 0 && u.calls >= l.maxCalls) return { ok: false, reason: `Plafond quotidien atteint : ${u.calls}/${l.maxCalls} appels IA` };
  if (l.maxUsd !== null && l.maxUsd >= 0 && u.usd !== null && u.usd >= l.maxUsd) return { ok: false, reason: `Budget IA quotidien atteint : ${u.usd.toFixed(2)} / ${l.maxUsd} USD` };
  return { ok: true, reason: null };
}

export type Price = { inPerMTok: number; outPerMTok: number };
/** Coût d'un appel en USD, ou null si aucun tarif n'est configuré. */
export function costUsd(tokensIn: number | null, tokensOut: number | null, p: Price | null): number | null {
  if (!p || tokensIn === null || tokensOut === null) return null;
  return Math.round(((tokensIn * p.inPerMTok + tokensOut * p.outPerMTok) / 1e6) * 1e6) / 1e6;
}
export function parsePrice(raw: string | null): Price | null {
  // Format app_config « ai_price_<fournisseur> » : "entrée/sortie" en USD par million de tokens, ex. "0.8/4".
  const m = String(raw ?? "").match(/^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/);
  return m ? { inPerMTok: Number(m[1]), outPerMTok: Number(m[2]) } : null;
}

/** Ligne ai_usage d'un appel réussi. En base : tokens_in/tokens_out NOT NULL (défaut 0), estimated_usd NOT NULL (défaut 0).
 *  - tokens absents de la réponse du fournisseur : l'appel est quand même compté, marqué « usage_missing » (jamais perdu) ;
 *  - aucun tarif configuré : estimated_usd omis (0 en base), marqué « price_missing » pour ne pas confondre avec un coût nul.
 *  Avant le correctif V6, la valeur null faisait échouer l'insertion : aucun appel compté, plafond inopérant. */
export function usageRow(base: { user_id: string; chat_id: number | null; provider: string; model: string; reply_id?: number | null }, tokensIn: number | null, tokensOut: number | null, price: Price | null): Record<string, unknown> {
  const tin = validTokens(tokensIn), tout = validTokens(tokensOut);
  const row: Record<string, unknown> = { ...base, tokens_in: tin ?? 0, tokens_out: tout ?? 0, outcome: "ok", error_category: null };
  if (tin === null || tout === null) row.error_category = "usage_missing";
  const usd = costUsd(tin, tout, price);
  if (usd !== null) row.estimated_usd = usd;
  else if (!row.error_category) row.error_category = "price_missing";
  return row;
}
function validTokens(n: number | null): number | null {
  return n !== null && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

// Plafond d'appels, réservation et journée de comptage : voir reservation.ts (réexportés pour les appels existants).
export { dayStartUtc, quotaByRank, quotaWithoutReservation } from "./reservation.ts";

/** Délai maximal d'attente d'une réponse en file : au-delà, la réponse est abandonnée (le message reste visible). */
export const MAX_QUEUE_HOURS = 24;
