// Garde-fous du module Qualité IA de l'API (vérifications statiques du code : aucun réseau, aucun secret).
import { assert, assertEquals } from "jsr:@std/assert@1";

const src = await Deno.readTextFile(new URL("./quality.ts", import.meta.url));
const mig = await Deno.readTextFile(new URL("../../supabase/migrations/20261211090000_ai_quality_center.sql", import.meta.url));
const engineSrc = [
  await Deno.readTextFile(new URL("../quality/rules.ts", import.meta.url)),
  await Deno.readTextFile(new URL("../quality/simulate.ts", import.meta.url)),
  await Deno.readTextFile(new URL("../quality/score.ts", import.meta.url)),
  await Deno.readTextFile(new URL("../quality/metrics.ts", import.meta.url)),
  await Deno.readTextFile(new URL("../quality/intervention.ts", import.meta.url)),
  await Deno.readTextFile(new URL("../quality/regression.ts", import.meta.url)),
].join("\n");

Deno.test("Qualité IA : aucun envoi Telegram, aucun appel IA, aucun fetch", () => {
  for (const s of [src, engineSrc]) {
    assert(!/\bsendBusiness\b|\btg\(|telegramCall|sendMessage|sendPhoto/.test(s), "envoi Telegram interdit");
    assert(!/\bfetch\(|NOTRACK|generateReply|api\.notrack/.test(s), "appel IA ou réseau interdit");
    assert(!/Deno\.env/.test(s), "aucun secret lu par le module");
  }
});

Deno.test("Qualité IA : aucune écriture dans les tables de conversation ni dans le prompt", () => {
  for (const t of ["messages", "replies", "chats", "examples", "instructions", "contact_memory", "conversation_actions", "payments", "bot_settings"]) {
    const re = new RegExp(`from\\("${t}"\\)[^;]*\\.(insert|update|upsert|delete)\\(`);
    assert(!re.test(src), `écriture interdite dans ${t}`);
  }
  // Écritures autorisées : uniquement les tables Qualité IA.
  const writes = [...src.matchAll(/from\("([a-z_]+)"\)[^;]*?\.(insert|update|upsert|delete)\(/g)].map((m) => m[1]);
  for (const w of writes) assert(w.startsWith("quality_"), `écriture inattendue : ${w}`);
  assert(!/\.delete\(/.test(src), "aucune suppression");
});

Deno.test("Qualité IA : chaque requête est limitée au compte connecté", () => {
  const queries = src.split(/db\.from\(/).slice(1);
  for (const q of queries) {
    const stmt = q.split(/\n\s*(?:const|await|return|if|for|\/\/)/)[0];
    assert(/user_id|\.insert\(\{ user_id|\.insert\(\{\s*\n?\s*user_id|rows/.test(stmt), `requête sans filtre user_id : ${stmt.slice(0, 120)}`);
  }
});

Deno.test("Qualité IA : chaque décision est journalisée", () => {
  for (const a of ["quality_run", "quality_anomaly_update", "quality_suggest", "quality_correction_save", "quality_regression", "quality_simulate"]) {
    let block = src.split(`case "${a}"`)[1].split(/\n    case "/)[0];
    // quality_run délègue à saveRun (sous verrou) : la journalisation doit s'y trouver.
    if (a === "quality_run") {
      assert(block.includes("saveRun(uid, days)"), "quality_run doit passer par saveRun");
      block = src.split("async function saveRun")[1].split("\nexport async function")[0];
    }
    assert(/await audit\(/.test(block), `${a} sans journal`);
  }
});

Deno.test("Migration : RLS active, lecture propriétaire seulement, aucune écriture navigateur", () => {
  for (const t of ["quality_runs", "quality_anomalies", "quality_corrections", "quality_audit_log"]) {
    assert(mig.includes(`alter table public.${t} enable row level security`), `${t} sans RLS`);
    assert(new RegExp(`on public\\.${t} for select to authenticated using \\(user_id = \\(select auth\\.uid\\(\\)\\)\\)`).test(mig), `${t} sans politique propriétaire`);
  }
  assert(/revoke all on public\.quality_runs, public\.quality_anomalies, public\.quality_corrections, public\.quality_audit_log from anon, authenticated/.test(mig));
  assert(!/grant (insert|update|delete|all)/i.test(mig), "aucun droit d'écriture accordé au navigateur");
  assert(!/(alter|drop) table public\.(?!quality_)/i.test(mig), "aucune table existante modifiée");
  assert(!/disable row level security/i.test(mig));
});

Deno.test("Qualité IA : les corrections ne vont jamais dans les exemples injectés au prompt", () => {
  assert(!/from\("examples"\)/.test(src));
  assertEquals((src.match(/status: "validated"/g) ?? []).length, 0);
});

Deno.test("protections CPU : comptage préalable, analyse sous budget, verrous, jamais de score partiel", () => {
  const src = Deno.readTextFileSync(new URL("./quality.ts", import.meta.url));
  assert(/count: "exact", head: true \}\)\.eq\("user_id", uid\)\.gte\("created_at", ctxStart\)/.test(src), "comptage des messages avant chargement");
  assert(src.includes("MAX_ANALYSED_MESSAGES + 1"), "chargement des messages arrêté à la limite");
  assert(!/analyzeConversation\(/.test(src), "toute analyse passe par analyseWithBudget");
  assert(src.includes('guarded(uid, `overview:${days}`') && src.includes('guarded(uid, `run:${days}`') && src.includes('guarded(uid, "regression"'), "calculs lourds sous verrou");
  assert(/if \(a\.partial\) return \{ partial: true/.test(src), "un résultat partiel ne renvoie aucun score");
  assert(/if \(a\.partial\) \{\s*return \{ status: 503/.test(src), "une analyse partielle n'est jamais enregistrée");
});
