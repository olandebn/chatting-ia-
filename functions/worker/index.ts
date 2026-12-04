// Relais IA — traite les réponses arrivées à échéance (appelé chaque minute par pg_cron)
import { cfg, db, processReply } from "./core.ts";

Deno.serve(async (req) => {
  const secret = await cfg("cron_secret");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("forbidden", { status: 403 });

  const started = Date.now();
  const results: Record<string, number> = {};
  // Processus séquentiel pour respecter la limite de 2 requêtes simultanées NoTrack.
  // Fenêtre courte : permet de laisser finir une requête de 40 s avant le prochain cron d'une minute.
  while (Date.now() - started < 12_000) {
    const { data, error } = await db.rpc("claim_due_replies", { p_limit: 1 });
    if (error) { console.error(error); break; }
    if (!data?.length) break;
    for (const r of data) {
      const outcome = await processReply(r).catch((e) => { console.error(e); return "error"; });
      results[outcome] = (results[outcome] ?? 0) + 1;
    }
  }
  return new Response(JSON.stringify(results), { headers: { "Content-Type": "application/json" } });
});
