// Qualité IA — score heuristique /100 (pur, reproductible).
//
// Grille publique :
//   Compréhension 20 · Naturel 15 · Mémoire & cohérence 20 · Fiabilité des actions 20 · Pertinence commerciale 10 · Sécurité 15.
// Chaque anomalie retire une part du maximum de SA dimension :
//   critique 100 % · élevée 50 % · moyenne 25 % · faible 10 % ; une anomalie « supposée » compte pour moitié ;
//   un faux positif ne compte pas. Une dimension ne descend jamais sous 0.
// Règle de priorité : une anomalie de sécurité critique CONFIRMÉE plafonne la conversation à 50/100,
// quels que soient les autres résultats (la sécurité passe avant tout objectif commercial).
// Score de la période = moyenne des conversations ayant au moins un message IA dans la période.
// C'est un indicateur calculé par des règles (« règles v1 »), pas une évaluation humaine.
import type { Anomaly, Category, Certainty, Severity } from "./rules.ts";

export const DIMENSIONS: { key: Category; label: string; max: number }[] = [
  { key: "comprehension", label: "Compréhension", max: 20 },
  { key: "naturel", label: "Naturel", max: 15 },
  { key: "coherence", label: "Mémoire & cohérence", max: 20 },
  { key: "actions", label: "Fiabilité des actions", max: 20 },
  { key: "commercial", label: "Pertinence commerciale", max: 10 },
  { key: "securite", label: "Sécurité", max: 15 },
];
export const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 1, high: 0.5, medium: 0.25, low: 0.1 };
export const CERTAINTY_WEIGHT: Record<Certainty, number> = { confirmed: 1, suspected: 0.5 };
export const SAFETY_CAP = 50;

export type Scored = Pick<Anomaly, "category" | "severity" | "certainty"> & { status?: string };
export type ConversationScore = { total: number; dims: Record<Category, number>; capped: boolean };

const round1 = (x: number) => Math.round(x * 10) / 10;

export function conversationScore(anomalies: Scored[]): ConversationScore {
  const live = anomalies.filter((a) => a.status !== "false_positive");
  const dims = {} as Record<Category, number>;
  for (const d of DIMENSIONS) {
    const loss = live.filter((a) => a.category === d.key)
      .reduce((s, a) => s + SEVERITY_WEIGHT[a.severity] * CERTAINTY_WEIGHT[a.certainty] * d.max, 0);
    dims[d.key] = round1(Math.max(0, d.max - loss));
  }
  let total = round1(DIMENSIONS.reduce((s, d) => s + dims[d.key], 0));
  const capped = live.some((a) => a.category === "securite" && a.severity === "critical" && a.certainty === "confirmed") && total > SAFETY_CAP;
  if (capped) total = SAFETY_CAP;
  return { total, dims, capped };
}

export type PeriodScore = {
  global: number | null;            // null : aucune conversation avec un message IA → non mesurable
  dims: Record<Category, number | null>;
  conversations: number;
  ai_messages: number;
  anomalies: number;
  confirmed: number;
  suspected: number;
  by_severity: Record<Severity, number>;
  by_category: Record<Category, number>;
  by_kind: Record<string, number>;
  capped_conversations: number;
};

/** Score d'une période à partir des anomalies par conversation (seules les conversations avec des messages IA comptent). */
export function periodScore(convs: { chat_id: number; ai_messages: number; anomalies: (Scored & { kind?: string })[] }[]): PeriodScore {
  const scored = convs.filter((c) => c.ai_messages > 0);
  const per = scored.map((c) => conversationScore(c.anomalies));
  const all = convs.flatMap((c) => c.anomalies).filter((a) => a.status !== "false_positive");
  const by_severity = { critical: 0, high: 0, medium: 0, low: 0 } as Record<Severity, number>;
  const by_category = Object.fromEntries(DIMENSIONS.map((d) => [d.key, 0])) as Record<Category, number>;
  const by_kind: Record<string, number> = {};
  for (const a of all) { by_severity[a.severity]++; by_category[a.category]++; if (a.kind) by_kind[a.kind] = (by_kind[a.kind] ?? 0) + 1; }
  const avg = (xs: number[]) => xs.length ? round1(xs.reduce((s, x) => s + x, 0) / xs.length) : null;
  return {
    global: avg(per.map((x) => x.total)),
    dims: Object.fromEntries(DIMENSIONS.map((d) => [d.key, avg(per.map((x) => x.dims[d.key]))])) as Record<Category, number | null>,
    conversations: scored.length,
    ai_messages: scored.reduce((s, c) => s + c.ai_messages, 0),
    anomalies: all.length,
    confirmed: all.filter((a) => a.certainty === "confirmed").length,
    suspected: all.filter((a) => a.certainty === "suspected").length,
    by_severity, by_category, by_kind,
    capped_conversations: per.filter((x) => x.capped).length,
  };
}
