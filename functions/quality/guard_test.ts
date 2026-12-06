// Protections de calcul : cache, budget de temps, analyse progressive, verrous — données synthétiques.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { analyzeConversation, type Bundle } from "./rules.ts";
import { alignedPeriod, analyseWithBudget, Busy, clearAnalysisCache, guarded, MAX_HEAVY_PER_INSTANCE } from "./guard.ts";

const P = { start: "2026-11-29T12:00:00Z", end: "2026-12-06T12:01:00Z" };
const TXT = ["coucou tu fais quoi", "je t'envoie une photo tout de suite", "tu comprends rien", "ça va et toi ?", "je t'envoie une photo tout de suite"];

function bundle(id: number, n: number): Bundle {
  const messages = Array.from({ length: n }, (_, i) => ({
    id: id * 1000 + i, role: (i % 2 ? "ai" : "contact") as "ai" | "contact", text: TXT[(i + id) % TXT.length],
    at: new Date(Date.parse("2026-12-01T10:00:00Z") + i * 60_000).toISOString(),
  }));
  return { chat: { id, title: `Contact ${id}` } as any, messages, replies: [], actions: [], confirmedPayments: [], unpricedLinks: [] };
}
const noPause = () => Promise.resolve();

Deno.test("cache : mêmes résultats que le moteur, conversation inchangée non réanalysée", async () => {
  clearAnalysisCache();
  const bs = [bundle(1, 12), bundle(2, 20), bundle(3, 6)];
  const a = await analyseWithBudget("u1", bs, P, { pause: noPause });
  assertEquals(a.partial, false);
  assertEquals(a.cached, 0);
  // Aucune règle modifiée : identique à l'appel direct du moteur.
  for (const r of a.results) assertEquals(r.anomalies, analyzeConversation(bs.find((b) => b.chat.id === r.chat_id)!, P));
  const b = await analyseWithBudget("u1", bs, P, { pause: noPause });
  assertEquals(b.cached, 3);
  assertEquals(b.results, a.results);
});

Deno.test("cache : un nouveau message, un changement de drapeau ou de période déclenche le recalcul", async () => {
  clearAnalysisCache();
  const bs = [bundle(1, 12), bundle(2, 20)];
  await analyseWithBudget("u1", bs, P, { pause: noPause });
  bs[0].messages.push({ id: 99999, role: "contact", text: "arrête de m'écrire", at: "2026-12-02T10:00:00Z" });
  (bs[1].chat as any).ai_suspended = true;
  const c = await analyseWithBudget("u1", bs, P, { pause: noPause });
  assertEquals(c.cached, 0);
  const d = await analyseWithBudget("u1", bs, { ...P, start: "2026-11-30T12:00:00Z" }, { pause: noPause });
  assertEquals(d.cached, 0);
});

Deno.test("cache : cloisonné par compte", async () => {
  clearAnalysisCache();
  const bs = [bundle(1, 12)];
  await analyseWithBudget("u1", bs, P, { pause: noPause });
  const other = await analyseWithBudget("u2", bs, P, { pause: noPause });
  assertEquals(other.cached, 0);
});

Deno.test("budget : arrêt avant la limite, résultat partiel, reprise progressive jusqu'au résultat complet", async () => {
  clearAnalysisCache();
  const bs = Array.from({ length: 10 }, (_, i) => bundle(i + 1, 10 + i));
  const full = await analyseWithBudget("ref", bs, P, { pause: noPause });
  clearAnalysisCache();
  // Horloge simulée : chaque lecture avance de 30 ms → environ 3 conversations par requête avec un budget de 100 ms.
  let t = 0;
  const clock = () => (t += 30);
  const seen: number[] = [];
  let r;
  for (let i = 0; i < 10; i++) {
    r = await analyseWithBudget("u1", bs, P, { budgetMs: 100, clock, pause: noPause });
    seen.push(r.analysed);
    if (!r.partial) break;
  }
  assert(seen[0] < 10, "la première requête doit s'arrêter avant la fin");
  for (let i = 1; i < seen.length; i++) assert(seen[i] > seen[i - 1], "chaque requête doit avancer");
  assertEquals(r!.partial, false);
  assertEquals(r!.results, full.results);
});

Deno.test("budget : le temps passé pendant les pauses (autres requêtes) n'est pas compté", async () => {
  clearAnalysisCache();
  const bs = Array.from({ length: 6 }, (_, i) => bundle(i + 1, 8));
  let t = 0;
  const clock = () => (t += 50);
  let pauses = 0;
  const pause = () => { pauses++; t += 10_000; return Promise.resolve(); };
  const r = await analyseWithBudget("u1", bs, P, { budgetMs: 5_000, clock, pause });
  assert(pauses > 0, "des pauses doivent laisser passer les autres requêtes");
  assertEquals(r.partial, false);
});

Deno.test("verrou : requête identique partagée, autre analyse du même compte refusée clairement", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let calls = 0;
  const job = () => { calls++; return gate.then(() => 42); };
  const a = guarded("u1", "overview:7", job);
  const b = guarded("u1", "overview:7", job);
  await assertRejects(() => guarded("u1", "run:7", () => Promise.resolve(1)), Busy, "déjà en cours");
  release();
  assertEquals(await a, 42);
  assertEquals(await b, 42);
  assertEquals(calls, 1);
  // Verrou libéré après la fin, même en cas d'erreur.
  await assertRejects(() => guarded("u1", "run:7", () => Promise.reject(new Error("x"))));
  assertEquals(await guarded("u1", "run:7", () => Promise.resolve(7)), 7);
});

Deno.test("verrou : nombre d'analyses lourdes simultanées borné par instance", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const jobs = Array.from({ length: MAX_HEAVY_PER_INSTANCE }, (_, i) => guarded(`x${i}`, "overview:1", () => gate));
  await assertRejects(() => guarded("autre", "overview:1", () => Promise.resolve()), Busy, "réessaie");
  release();
  await Promise.all(jobs);
});

Deno.test("période alignée : stable sur 5 minutes, couvre toujours l'instant présent", () => {
  const now = Date.parse("2026-12-06T12:03:20Z");
  const a = alignedPeriod(7, now), b = alignedPeriod(7, now + 60_000);
  assertEquals(a, b);
  assert(Date.parse(a.end) > now + 60_000);
  assert(Date.parse(a.start) <= now - 7 * 864e5);
  assert(now - 7 * 864e5 - Date.parse(a.start) < 5 * 60_000);
});
