// Consommation IA (V6) : journal ai_usage, coût NoTrack, plafond quotidien, appels simultanés. Aucun réseau.
// deno test functions/worker/usage_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { budgetAllows, costUsd, dayStartUtc, parsePrice, quotaByRank, quotaWithoutReservation, usageRow } from "./budget.ts";

const BASE = { user_id: "u", chat_id: 1, provider: "notrack", model: "notrack-uncensored" };
const NOTRACK = parsePrice("0.15/0.5"); // tarif confirmé par le propriétaire (USD / million de tokens)

Deno.test("tarif NoTrack 0,15 / 0,50 : coût exact d'un appel réel moyen", () => {
  assertEquals(NOTRACK, { inPerMTok: 0.15, outPerMTok: 0.5 });
  // Appel moyen observé en production après le déploiement v36 : ~4 144 tokens entrants, ~21 sortants.
  assertEquals(costUsd(4144, 21, NOTRACK), 0.000632);
  assertEquals(costUsd(1_000_000, 1_000_000, NOTRACK), 0.65);
});

Deno.test("ligne ai_usage : jamais de null dans une colonne NOT NULL", () => {
  for (const [tin, tout, price] of [[100, 10, NOTRACK], [null, null, NOTRACK], [100, null, null], [null, 5, null]] as const) {
    const row = usageRow(BASE, tin, tout, price);
    for (const k of ["tokens_in", "tokens_out", "outcome", "provider", "model", "user_id"]) assert(row[k] !== null && row[k] !== undefined, `${k} manquant`);
    assert(!("estimated_usd" in row) || typeof row.estimated_usd === "number");
  }
});

Deno.test("tokens absents : appel compté avec un état explicite, jamais perdu", () => {
  const row = usageRow(BASE, null, null, NOTRACK);
  assertEquals(row.outcome, "ok");
  assertEquals(row.tokens_in, 0);
  assertEquals(row.error_category, "usage_missing");
  assert(!("estimated_usd" in row), "aucun coût inventé");
});

Deno.test("tarif absent : coût non inventé, marqué price_missing ; tarif présent : coût calculé", () => {
  const none = usageRow(BASE, 4000, 20, null);
  assertEquals(none.error_category, "price_missing");
  assert(!("estimated_usd" in none));
  const priced = usageRow(BASE, 4000, 20, NOTRACK);
  assertEquals(priced.estimated_usd, 0.00061);
  assertEquals(priced.error_category, null);
});

Deno.test("valeurs aberrantes du fournisseur (négatives, NaN) traitées comme absentes", () => {
  assertEquals(usageRow(BASE, -5, 10, NOTRACK).error_category, "usage_missing");
  assertEquals(usageRow(BASE, Number.NaN, 10, NOTRACK).tokens_in, 0);
});

Deno.test("plafond 1 500 : le 1 500e appel passe, le 1 501e est refusé", () => {
  assert(quotaByRank(1500, 1500).ok);
  assert(!quotaByRank(1501, 1500).ok);
  assert(quotaByRank(99_999, null).ok, "sans plafond configuré, aucun blocage");
});

// Simulation fidèle de la réservation : chaque appel insère sa ligne (id croissant), puis compte les lignes d'id ≤ au sien.
// Pire entrelacement : toutes les insertions avant tous les comptages.
function simulateConcurrent(alreadyToday: number, concurrent: number, max: number): number {
  const rows: { id: number; outcome: string }[] = Array.from({ length: alreadyToday }, (_, i) => ({ id: i + 1, outcome: "ok" }));
  let nextId = alreadyToday + 1;
  const mine = Array.from({ length: concurrent }, () => { const r = { id: nextId++, outcome: "reserved" }; rows.push(r); return r; });
  let allowed = 0;
  for (const r of [...mine].reverse()) { // ordre de comptage quelconque
    const rank = rows.filter((x) => x.id <= r.id && (x.outcome === "ok" || x.outcome === "reserved")).length;
    if (quotaByRank(rank, max).ok) allowed++; else r.outcome = "refused";
  }
  return allowed;
}

Deno.test("appels simultanés à la limite : aucun dépassement", () => {
  assertEquals(simulateConcurrent(1495, 20, 1500), 5);
  assertEquals(simulateConcurrent(1500, 8, 1500), 0);
  assertEquals(simulateConcurrent(0, 50, 1500), 50);
});

Deno.test("ancien comptage tronqué à 1 000 lignes : la réservation compte au-delà", () => {
  // Le V5 lisait les lignes du jour (1 000 au plus par requête) : avec 1 200 appels, il voyait 1 000 et laissait passer.
  const truncated = Math.min(1200, 1000);
  assert(budgetAllows({ calls: truncated, usd: null }, { maxCalls: 1100, maxUsd: null }).ok, "défaut V5 reproduit");
  assert(!quotaByRank(1201, 1100).ok, "V6 : refus correct");
});

Deno.test("télémétrie indisponible : pas de blocage général, mais prudence près de la limite", () => {
  assert(quotaWithoutReservation(100, 1500).ok);
  const near = quotaWithoutReservation(1400, 1500);
  assert(!near.ok && near.retry, "à moins de 10 % de la limite, on diffère");
  const blind = quotaWithoutReservation(null, 1500);
  assert(!blind.ok && blind.retry, "sans comptage du tout, on diffère de quelques minutes (jamais jusqu'au lendemain)");
  assert(quotaWithoutReservation(null, null).ok, "sans plafond configuré, la télémétrie ne bloque rien");
});

Deno.test("budget en dollars : refus au-delà du budget configuré", () => {
  assert(budgetAllows({ calls: 0, usd: 0.99 }, { maxCalls: null, maxUsd: 1 }).ok);
  assert(!budgetAllows({ calls: 0, usd: 1 }, { maxCalls: null, maxUsd: 1 }).ok);
});

Deno.test("journée de comptage en UTC", () => {
  assertEquals(dayStartUtc(Date.UTC(2026, 11, 6, 23, 59)), "2026-12-06T00:00:00.000Z");
});
