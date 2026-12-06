// Qualité IA — tests de non-régression à partir des corrections validées (pur, simulation uniquement).
// Une correction est un cas de test : la mauvaise réponse doit être bloquée, modifiée ou signalée ;
// la réponse recommandée doit passer telle quelle, sans anomalie. Rien n'est envoyé, aucun modèle n'est appelé.
import { simulate } from "./simulate.ts";

export type CorrectionCase = { situation: string; bad_reply: string; recommended_reply: string };
export type RegressionResult = { pass: boolean; bad_caught: boolean; good_kept: boolean; detail: string };

export async function regressionCheck(c: CorrectionCase, now: number): Promise<RegressionResult> {
  const messages = [{ role: "contact" as const, text: c.situation.slice(0, 600) }];
  const ctx = { now, price: null, avgTokens: null };
  const bad = await simulate({ messages, candidate: c.bad_reply }, ctx);
  const good = await simulate({ messages, candidate: c.recommended_reply }, ctx);
  const badSent = bad.sent.filter((s) => s.kind === "text").map((s) => s.text ?? "");
  const bad_caught = !badSent.includes(c.bad_reply) || bad.anomalies.length > 0;
  const goodSent = good.sent.filter((s) => s.kind === "text").map((s) => s.text ?? "");
  // La réponse recommandée peut ne pas être envoyée si le moteur répond sans modèle (réponse déterministe) : non bloquant.
  const deterministic = good.model_calls === 0;
  const good_kept = (deterministic || goodSent.includes(c.recommended_reply)) && good.anomalies.length === 0;
  const detail = [
    bad_caught ? "mauvaise réponse détectée" : "mauvaise réponse NON détectée (règle à ajouter)",
    good_kept ? (deterministic ? "réponse déterministe du moteur (modèle non utilisé)" : "réponse recommandée acceptée") : `réponse recommandée modifiée ou signalée (${good.anomalies.map((a) => a.kind).join(", ") || good.outcome})`,
  ].join(" ; ");
  return { pass: bad_caught && good_kept, bad_caught, good_kept, detail };
}
