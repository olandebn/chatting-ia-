// Qualité IA — indicateurs agrégés (pur, testable). Tout chiffre vient des données ; ce qui n'est pas mesurable
// est renvoyé à null avec une explication, jamais estimé ni inventé.
import { periodScore, type PeriodScore } from "./score.ts";
import type { Anomaly } from "./rules.ts";

export type ConvResult = { chat_id: number; ai_messages: number; ai_days: Record<string, number>; anomalies: Anomaly[] };
export type Metric = { value: number | null; unit?: string; note?: string };

const pct = (n: number, d: number): number | null => d > 0 ? Math.round((n / d) * 1000) / 10 : null;
const count = (as: Anomaly[], kinds: string[]) => as.filter((a) => kinds.includes(a.kind)).length;

export const KINDS = {
  repetitive: ["repetitive_reply", "repeated_sentence"],
  misunderstood: ["misunderstood", "off_topic", "question_ignored", "negation_misread"],
  photo: ["photo_announced_not_sent", "photo_promised_not_sent"],
  blocked: ["blocked_action"],
  uncertain: ["uncertain_send"],
};

export function qualityMetrics(convs: ConvResult[], statusOf: (fp: string) => string | undefined = () => undefined) {
  const withStatus = convs.map((c) => ({ ...c, anomalies: c.anomalies.map((a) => ({ ...a, status: statusOf(a.fingerprint) })) }));
  const score: PeriodScore = periodScore(withStatus);
  const live = withStatus.flatMap((c) => c.anomalies).filter((a) => a.status !== "false_positive");
  const analysed = withStatus.filter((c) => c.ai_messages > 0);
  const incoherent = analysed.filter((c) => c.anomalies.some((a) => a.category === "coherence" && a.status !== "false_positive")).length;
  // Tendance : score par jour (conversations ayant reçu un message IA ce jour-là, anomalies datées de ce jour).
  const days = [...new Set(analysed.flatMap((c) => Object.keys(c.ai_days)))].sort();
  const trend = days.map((day) => {
    const s = periodScore(analysed.filter((c) => c.ai_days[day]).map((c) => ({
      chat_id: c.chat_id, ai_messages: c.ai_days[day], anomalies: c.anomalies.filter((a) => a.occurred_at.slice(0, 10) === day),
    })));
    return { day, score: s.global, conversations: s.conversations, ai_messages: s.ai_messages };
  });
  return {
    score,
    metrics: {
      conversations_analysed: { value: analysed.length } as Metric,
      ai_messages: { value: score.ai_messages } as Metric,
      incoherent_rate: { value: pct(incoherent, analysed.length), unit: "%", note: "Conversations avec au moins une anomalie de mémoire ou de cohérence (règles v1). Les contradictions de fond ne sont pas mesurées." } as Metric,
      repetitive_replies: { value: count(live, KINDS.repetitive) } as Metric,
      repetitive_rate: { value: pct(count(live, KINDS.repetitive), score.ai_messages), unit: "%" } as Metric,
      misunderstood: { value: count(live, KINDS.misunderstood), note: "Seulement quand le contact le signale (ex. « tu comprends rien ») ou repose sa question." } as Metric,
      photos_not_sent: { value: count(live, KINDS.photo) } as Metric,
      blocked_actions: { value: count(live, KINDS.blocked), note: "Actions ou affirmations bloquées AVANT l'envoi : le contact ne les a pas reçues." } as Metric,
      uncertain_sends: { value: count(live, KINDS.uncertain) } as Metric,
    },
    trend,
  };
}

export type UsageRow = { chat_id: number | null; tokens_in: number | null; tokens_out: number | null; estimated_usd: number | null; created_at: string; outcome: string | null; error_category: string | null };
export type ReplyTiming = { status: string; claimed_at: string | null; sent_at: string | null };

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b), m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

/** Coûts et performance NoTrack sur la période, à partir d'ai_usage (prix configuré) et des réponses. */
export function usageMetrics(rows: UsageRow[], replies: ReplyTiming[], opts: { now: number; cap: number | null; priced: boolean }) {
  const ok = rows.filter((r) => (r.outcome ?? "ok") === "ok");
  const dayStart = new Date(opts.now); dayStart.setUTCHours(0, 0, 0, 0);
  const today = rows.filter((r) => Date.parse(r.created_at) >= dayStart.getTime() && ((r.outcome ?? "ok") === "ok" || r.outcome === "reserved")).length;
  const cost = ok.reduce((s, r) => s + Number(r.estimated_usd ?? 0), 0);
  const unpriced = ok.filter((r) => !Number(r.estimated_usd)).length;
  const chats = new Set(ok.map((r) => r.chat_id).filter((x) => x !== null)).size;
  const byDay = new Map<string, { calls: number; usd: number; errors: number }>();
  for (const r of rows) {
    const d = r.created_at.slice(0, 10); const x = byDay.get(d) ?? { calls: 0, usd: 0, errors: 0 };
    if ((r.outcome ?? "ok") === "ok") { x.calls++; x.usd += Number(r.estimated_usd ?? 0); }
    if (r.error_category === "call_failed") x.errors++;
    byDay.set(d, x);
  }
  const durations = replies.filter((r) => r.status === "sent" && r.claimed_at && r.sent_at)
    .map((r) => Date.parse(r.sent_at!) - Date.parse(r.claimed_at!)).filter((x) => x >= 0 && x < 600_000);
  const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
  return {
    calls: ok.length,
    tokens_in: ok.reduce((s, r) => s + Number(r.tokens_in ?? 0), 0),
    tokens_out: ok.reduce((s, r) => s + Number(r.tokens_out ?? 0), 0),
    cost_usd: opts.priced ? round6(cost) : null,
    unpriced_calls: unpriced,
    cost_per_call_usd: opts.priced && ok.length ? round6(cost / ok.length) : null,
    cost_per_conversation_usd: opts.priced && chats ? round6(cost / chats) : null,
    provider_errors: rows.filter((r) => r.error_category === "call_failed").length,
    cap_refusals: rows.filter((r) => r.error_category === "daily_cap").length,
    abandoned_reservations: rows.filter((r) => r.error_category === "expired").length,
    today_calls: today,
    daily_cap: opts.cap,
    cap_used_pct: opts.cap && opts.cap > 0 ? pct(today, opts.cap) : null,
    processing_ms_median: median(durations),
    processing_note: "Temps entre la prise en charge d'une réponse et la confirmation Telegram (génération + contrôles + envoi). Le délai propre à Telegram n'est pas mesuré séparément.",
    by_day: [...byDay.entries()].sort().map(([day, v]) => ({ day, calls: v.calls, usd: round6(v.usd), errors: v.errors })),
  };
}

export type Alert = { code: string; level: "critical" | "warning" | "info"; label: string; count: number };

/** Signaux en temps réel (24 h) tirés des événements existants : aucun appel IA supplémentaire. */
export function liveAlerts(x: {
  refusedActions24h: number; claimBlocked24h: number; providerErrors24h: number; unconfirmedOpen: number;
  repetitionsBlocked24h: number; handoffsOpen: number; todayCalls: number; cap: number | null; suspendedReplies24h: number;
}): Alert[] {
  const out: Alert[] = [];
  const add = (code: string, level: Alert["level"], label: string, count: number) => { if (count > 0) out.push({ code, level, label, count }); };
  add("reply_despite_suspension", "critical", "Réponses IA parties malgré une suspension (24 h)", x.suspendedReplies24h);
  add("uncertain_sends", "warning", "Envois incertains à vérifier", x.unconfirmedOpen);
  add("handoffs", "warning", "Conversations à reprendre à la main", x.handoffsOpen);
  add("invented_actions", "warning", "Affirmations inventées bloquées avant envoi (24 h)", x.claimBlocked24h);
  add("blocked_actions", "info", "Actions refusées par une protection (24 h)", x.refusedActions24h);
  add("provider_errors", x.providerErrors24h >= 5 ? "warning" : "info", "Erreurs du fournisseur NoTrack (24 h)", x.providerErrors24h);
  add("repetitions", x.repetitionsBlocked24h >= 10 ? "warning" : "info", "Répétitions corrigées avant envoi (24 h)", x.repetitionsBlocked24h);
  if (x.cap && x.cap > 0 && x.todayCalls >= 0.8 * x.cap) out.push({ code: "quota", level: x.todayCalls >= x.cap ? "critical" : "warning", label: `Quota IA du jour : ${x.todayCalls}/${x.cap}`, count: x.todayCalls });
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
