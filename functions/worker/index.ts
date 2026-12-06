// Relais IA — traite les réponses arrivées à échéance (appelé chaque minute par pg_cron)
import { cfg, db, processReply, queueSnapshot, reconcileStaleSends } from "./core.ts";
import { queueMetrics } from "./queue_metrics.ts";
import { completePaidDeliveries } from "./stars_db.ts";

Deno.serve(async (req) => {
  const secret = await cfg("cron_secret");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("forbidden", { status: 403 });

  const started = Date.now();
  const results: Record<string, number> = {};
  // Envois interrompus par un arrêt du worker : clos sans jamais renvoyer.
  const reconciled = await reconcileStaleSends().catch((e) => { console.error("reconcileStaleSends", e); return 0; });
  if (reconciled) results.reconciled = reconciled;
  // Ventes Stars payées (preuve Telegram enregistrée) mais livraison interrompue : reprise, chaque photo au plus une fois.
  const redelivered = await completePaidDeliveries(null, 60_000, 24 * 3600_000, 2).catch((e) => { console.error("completePaidDeliveries", e); return []; });
  if (redelivered.length) results.stars_redelivered = redelivered.filter((r) => r.ok).length;
  // Processus séquentiel pour respecter la limite de 2 requêtes simultanées NoTrack.
  // Fenêtre courte : permet de laisser finir une requête de 40 s avant le prochain cron d'une minute.
  // Plafond par exécution : borne le temps total même si chaque réponse est rapide (le cron suivant prend le relais).
  const MAX_REPLIES_PER_RUN = 8;
  let handled = 0;
  while (Date.now() - started < 12_000 && handled < MAX_REPLIES_PER_RUN) {
    const { data, error } = await db.rpc("claim_due_replies", { p_limit: 1 });
    if (error) { console.error(error); break; }
    if (!data?.length) break;
    for (const r of data) {
      const outcome = await processReply(r).catch((e) => { console.error(e); return "error"; });
      results[outcome] = (results[outcome] ?? 0) + 1;
      handled++;
    }
  }
  // Mesures de file (sans texte ni identifiant) : retard qui s'accumule malgré le plafond, envois bloqués ou incertains.
  const sample = await queueSnapshot().catch(() => null);
  const queue = sample ? queueMetrics(sample, Date.now()) : null;
  if (queue) {
    console.log(JSON.stringify({ queue, handled, ms: Date.now() - started }));
    if (queue.alert) console.warn(queue.alert);
  }
  return new Response(JSON.stringify({ ...results, queue }), { headers: { "Content-Type": "application/json" } });
});
