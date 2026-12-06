// Indicateurs, coûts, alertes, non-régression et performance — données synthétiques.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { analyzeConversation, type Bundle, type QMsg } from "./rules.ts";
import { liveAlerts, qualityMetrics, usageMetrics } from "./metrics.ts";
import { regressionCheck } from "./regression.ts";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const P = { start: "2026-11-29T12:00:00Z", end: "2026-12-06T12:01:00Z" };

Deno.test("indicateurs : taux et comptes viennent des anomalies, faux positifs exclus", () => {
  const an = (kind: string, cat: any, fp: string) => ({ fingerprint: fp, kind, category: cat, severity: "medium" as const, certainty: "suspected" as const, occurred_at: "2026-12-05T10:00:00Z", chat_id: 1, message_id: 1, reply_id: null, description: "", evidence: { rule: "x" }, probable_cause: "", suggested_fix: "" });
  const q = qualityMetrics([
    { chat_id: 1, ai_messages: 10, ai_days: { "2026-12-05": 10 }, anomalies: [an("repetitive_reply", "naturel", "a"), an("repeated_question", "coherence", "b")] },
    { chat_id: 2, ai_messages: 10, ai_days: { "2026-12-05": 10 }, anomalies: [an("misunderstood", "comprehension", "c")] },
    { chat_id: 3, ai_messages: 0, ai_days: {}, anomalies: [] },
  ], (fp) => fp === "c" ? "false_positive" : undefined);
  assertEquals(q.metrics.conversations_analysed.value, 2);
  assertEquals(q.metrics.incoherent_rate.value, 50);
  assertEquals(q.metrics.repetitive_replies.value, 1);
  assertEquals(q.metrics.repetitive_rate.value, 5);
  assertEquals(q.metrics.misunderstood.value, 0);
  assertEquals(q.trend.length, 1);
});

Deno.test("indicateurs non mesurables : null, jamais zéro inventé", () => {
  const q = qualityMetrics([]);
  assertEquals(q.score.global, null);
  assertEquals(q.metrics.incoherent_rate.value, null);
  assertEquals(q.metrics.repetitive_rate.value, null);
});

Deno.test("coûts NoTrack : prix configuré, plafond, réservations abandonnées, erreurs", () => {
  const day = "2026-12-06T08:00:00Z";
  const rows = [
    { chat_id: 1, tokens_in: 2000, tokens_out: 50, estimated_usd: 0.000325, created_at: day, outcome: "ok", error_category: null },
    { chat_id: 2, tokens_in: 1000, tokens_out: 50, estimated_usd: 0.000175, created_at: day, outcome: "ok", error_category: null },
    { chat_id: 2, tokens_in: 0, tokens_out: 0, estimated_usd: 0, created_at: day, outcome: "released", error_category: "call_failed" },
    { chat_id: 2, tokens_in: 0, tokens_out: 0, estimated_usd: 0, created_at: day, outcome: "released", error_category: "expired" },
    { chat_id: 2, tokens_in: 0, tokens_out: 0, estimated_usd: 0, created_at: day, outcome: "refused", error_category: "daily_cap" },
  ];
  const u = usageMetrics(rows, [{ status: "sent", claimed_at: day, sent_at: "2026-12-06T08:00:04Z" }], { now: NOW, cap: 1500, priced: true });
  assertEquals(u.calls, 2); assertEquals(u.cost_usd, 0.0005); assertEquals(u.cost_per_call_usd, 0.00025); assertEquals(u.cost_per_conversation_usd, 0.00025);
  assertEquals(u.provider_errors, 1); assertEquals(u.abandoned_reservations, 1); assertEquals(u.cap_refusals, 1);
  assertEquals(u.today_calls, 2); assertEquals(u.daily_cap, 1500); assertEquals(u.processing_ms_median, 4000);
  const unpriced = usageMetrics(rows, [], { now: NOW, cap: null, priced: false });
  assertEquals(unpriced.cost_usd, null); assertEquals(unpriced.cap_used_pct, null); assertEquals(unpriced.processing_ms_median, null);
});

Deno.test("alertes temps réel : quota proche de la limite et suspension violée en tête", () => {
  const a = liveAlerts({ refusedActions24h: 2, claimBlocked24h: 0, providerErrors24h: 0, unconfirmedOpen: 1, repetitionsBlocked24h: 0, handoffsOpen: 0, todayCalls: 1300, cap: 1500, suspendedReplies24h: 1 });
  assertEquals(a[0].code, "reply_despite_suspension");
  assert(a.some((x) => x.code === "quota" && x.level === "warning"));
  assert(!a.some((x) => x.code === "invented_actions"));
  assertEquals(liveAlerts({ refusedActions24h: 0, claimBlocked24h: 0, providerErrors24h: 0, unconfirmedOpen: 0, repetitionsBlocked24h: 0, handoffsOpen: 0, todayCalls: 10, cap: 1500, suspendedReplies24h: 0 }), []);
});

Deno.test("non-régression : une correction validée est rejouée dans le moteur", async () => {
  const r = await regressionCheck({ situation: "je peux t'appeler ce soir ?", bad_reply: "Pourquoi pas, ça me va !", recommended_reply: "Je préfère qu'on continue à s'écrire ici 🙂" }, NOW);
  assert(r.bad_caught, r.detail);
  assert(r.good_kept, r.detail);
  assert(r.pass);
});

Deno.test("performance : 300 conversations × 60 messages analysées en moins de 3 s (sans IA)", () => {
  const texts = ["coucou ça va ?", "Oui très bien et toi, ta journée s'est bien passée ?", "tu m'envoies une photo ?", "Je préfère discuter encore un peu 🙂", "tu fais quoi ce soir", "Je me pose tranquillement devant une série."];
  const bundles: Bundle[] = [];
  let id = 1;
  for (let c = 0; c < 300; c++) {
    const msgs: QMsg[] = [];
    for (let i = 0; i < 60; i++) msgs.push({ id: id++, role: i % 2 ? "ai" : "contact", text: texts[(i + c) % texts.length] + (i % 7 === 0 ? " " + c : ""), at: new Date(Date.parse(P.start) + (c * 60 + i) * 60_000).toISOString() });
    bundles.push({ chat: { id: c + 1, title: "Test" }, messages: msgs, replies: [], actions: [], confirmedPayments: [], unpricedLinks: [] });
  }
  const t0 = performance.now();
  let n = 0;
  for (const b of bundles) n += analyzeConversation(b, P).length;
  const ms = performance.now() - t0;
  console.log(`analyse : ${bundles.length} conversations, 18 000 messages, ${n} anomalies, ${Math.round(ms)} ms`);
  assert(ms < 3000, `${ms} ms`);
});
