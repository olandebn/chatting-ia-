// Mesures de la file des réponses, journalisées à chaque exécution du worker (aucun texte, aucun identifiant de contact).
// Sert à repérer un retard qui s'accumule (plafond de 8 réponses par exécution) ou des envois bloqués.

/** Retard toléré avant alerte : au-delà, des réponses dues attendent plus de 3 exécutions du cron. */
export const QUEUE_LAG_ALERT_S = 180;

export type QueueSample = { dueCount: number; oldestDueAt: string | null; sending: number; unconfirmed: number };
export type QueueMetrics = { due: number; lag_s: number; sending: number; unconfirmed: number; alert: string | null };

export function queueMetrics(s: QueueSample, now: number): QueueMetrics {
  const lag = s.oldestDueAt ? Math.max(0, Math.round((now - Date.parse(s.oldestDueAt)) / 1000)) : 0;
  const alert = lag > QUEUE_LAG_ALERT_S ? `file en retard : ${s.dueCount} réponse(s) due(s), la plus ancienne depuis ${lag} s` : null;
  return { due: s.dueCount, lag_s: lag, sending: s.sending, unconfirmed: s.unconfirmed, alert };
}
