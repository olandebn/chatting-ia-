// Mesures de file et plafond de 8 réponses par exécution : pas de famine, retard borné et visible.
// Simulation pure (aucune base, aucun Telegram) : prouve la logique, pas le comportement en production.
// deno test functions/worker/queue_metrics_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { QUEUE_LAG_ALERT_S, queueMetrics } from "./queue_metrics.ts";

const NOW = Date.parse("2026-12-06T02:00:00Z");

Deno.test("file vide : retard nul, pas d'alerte", () => {
  assertEquals(queueMetrics({ dueCount: 0, oldestDueAt: null, sending: 0, unconfirmed: 2 }, NOW),
    { due: 0, lag_s: 0, sending: 0, unconfirmed: 2, alert: null });
});

Deno.test("retard sous le seuil : mesuré sans alerte ; au-delà : alerte sans texte ni identifiant", () => {
  const ok = queueMetrics({ dueCount: 3, oldestDueAt: new Date(NOW - 90_000).toISOString(), sending: 1, unconfirmed: 0 }, NOW);
  assertEquals([ok.lag_s, ok.alert], [90, null]);
  const late = queueMetrics({ dueCount: 12, oldestDueAt: new Date(NOW - (QUEUE_LAG_ALERT_S + 60) * 1000).toISOString(), sending: 0, unconfirmed: 0 }, NOW);
  assertEquals(late.lag_s, QUEUE_LAG_ALERT_S + 60);
  assertEquals(late.alert, `file en retard : 12 réponse(s) due(s), la plus ancienne depuis ${QUEUE_LAG_ALERT_S + 60} s`);
});

Deno.test("échéance future (horloge décalée) : retard jamais négatif", () => {
  assertEquals(queueMetrics({ dueCount: 1, oldestDueAt: new Date(NOW + 5000).toISOString(), sending: 0, unconfirmed: 0 }, NOW).lag_s, 0);
});

// claim_due_replies sert les réponses par due_at croissant (ORDER BY due_at, vérifié en production) : premier dû, premier servi.
function simulate(arrivalsPerMinute: number[], cap = 8) {
  const queue: { due: number }[] = [];
  const waits: number[] = [];
  for (let minute = 0; minute < arrivalsPerMinute.length + 30; minute++) {
    for (let i = 0; i < (arrivalsPerMinute[minute] ?? 0); i++) queue.push({ due: minute });
    queue.sort((a, b) => a.due - b.due);
    for (const r of queue.splice(0, cap)) waits.push(minute - r.due);
  }
  return { left: queue.length, maxWait: Math.max(...waits), served: waits.length };
}

Deno.test("plafond 8/exécution : pic réel observé (11 réponses en une minute) écoulé à la minute suivante", () => {
  const r = simulate([3, 11, 2, 6, 1]);
  assertEquals(r.left, 0);
  assertEquals(r.served, 23);
  assertEquals(r.maxWait, 1);
});

Deno.test("plafond 8/exécution : rafale de 40 → aucune famine, la plus ancienne n'attend jamais derrière les nouvelles", () => {
  const r = simulate([40, 4, 4, 4, 4, 4, 4]);
  assertEquals(r.left, 0);
  assertEquals(r.served, 64);
  // 40 d'un coup + 4/min : la file se vide en ~8 minutes ; attente maximale bornée et mesurée (alerte au-delà de 3 min).
  assertEquals(r.maxWait <= 8, true);
});
