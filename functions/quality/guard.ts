// Relais IA V6 — Qualité IA : protections de calcul (temps CPU, recalculs, requêtes simultanées).
//
// Une Edge Function dispose d'environ 2 s de temps CPU par requête et sert aussi les actions habituelles de Relais IA.
// Ce module ne change AUCUNE règle métier : il décide seulement quand calculer, quand réutiliser un résultat
// déjà calculé et quand s'arrêter.
//   * Cache par conversation : une conversation inchangée (mêmes messages, envois, actions, drapeaux, paiements)
//     n'est pas réanalysée pour la même période.
//   * Budget de temps : l'analyse s'arrête avant la limite et renvoie un résultat « partiel ». Les conversations déjà
//     analysées restent en cache, donc la requête suivante reprend où elle s'est arrêtée (analyse progressive).
//   * Pauses régulières : les autres requêtes servies par la même instance ne sont pas bloquées.
//   * Verrou : une seule analyse lourde à la fois par compte, deux au plus par instance ; une requête identique
//     déjà en cours est partagée au lieu d'être recalculée.
import { analyzeConversation, type Anomaly, type Bundle, type Period } from "./rules.ts";
import type { ConvResult } from "./metrics.ts";

/** Temps d'analyse maximal par requête (le chargement et les agrégats restent sous les 2 s de CPU). */
export const ANALYSIS_BUDGET_MS = 1_000;
/** Pause toutes les ~40 ms de calcul pour laisser passer les autres requêtes de la fonction. */
export const YIELD_EVERY_MS = 40;
/** Estimation de départ (mesurée hors production ≈ 0,12 ms par message), corrigée dès la première conversation. */
export const INITIAL_MS_PER_MESSAGE = 0.25;
export const CACHE_MAX_ENTRIES = 3_000;
export const MAX_HEAVY_PER_INSTANCE = 2;
/** La période est alignée sur 5 minutes : deux affichages rapprochés portent sur la même période (cache utile). */
export const PERIOD_STEP_MS = 5 * 60_000;

type Entry = { sig: string; anomalies: Anomaly[] };
const cache = new Map<string, Entry>();
export const cacheStats = { hits: 0, misses: 0 };

/** Empreinte bon marché de tout ce qui influence l'analyse d'une conversation (aucun texte conservé). */
export function bundleSignature(b: Bundle, p: Period): string {
  let h = 0;
  const mix = (n: number) => { h = (Math.imul(h, 31) + (n | 0)) | 0; };
  const str = (s: unknown) => { const x = String(s ?? ""); mix(x.length); for (let i = 0; i < x.length; i += 7) mix(x.charCodeAt(i)); };
  for (const m of b.messages) { mix(Number(m.id)); str(m.role); mix(m.text.length); str(m.at); }
  for (const r of b.replies as any[]) { mix(Number(r.id)); str(r.status); str(r.error); str(r.sent_at); }
  for (const a of b.actions as any[]) { mix(Number(a.id)); str(a.action); str(a.status); str(a.error); }
  str(JSON.stringify(b.chat));
  for (const x of b.confirmedPayments) str(x);
  for (const x of b.unpricedLinks) str(x);
  return `${p.start}|${p.end}|${b.messages.length}|${b.replies.length}|${b.actions.length}|${h}`;
}

function remember(key: string, e: Entry) {
  if (cache.size >= CACHE_MAX_ENTRIES) {
    // Les plus anciennes entrées partent en premier (ordre d'insertion de Map).
    const drop = Math.ceil(CACHE_MAX_ENTRIES / 10);
    let i = 0;
    for (const k of cache.keys()) { if (i++ >= drop) break; cache.delete(k); }
  }
  cache.delete(key);
  cache.set(key, e);
}

export function clearAnalysisCache(uid?: string) {
  if (!uid) { cache.clear(); return; }
  for (const k of cache.keys()) if (k.startsWith(uid + ":")) cache.delete(k);
}

export type BudgetedResult = { results: ConvResult[]; analysed: number; total: number; partial: boolean; cached: number; analysis_ms: number };

/**
 * Analyse les conversations dans la limite de temps. Les conversations en cache sont servies d'abord (gratuites),
 * puis les autres, les plus longues en premier : un éventuel dépassement arrive quand le budget est encore entier.
 * Avant chaque conversation, son coût est estimé (vitesse mesurée sur cette requête) : si elle ne tient plus dans le
 * budget, l'analyse s'arrête et reprendra à la requête suivante. Au moins une conversation est toujours analysée,
 * pour que chaque requête fasse avancer l'analyse.
 */
export async function analyseWithBudget(
  uid: string, bundles: Bundle[], p: Period,
  opts: { budgetMs?: number; clock?: () => number; pause?: () => Promise<void> } = {},
): Promise<BudgetedResult> {
  const clock = opts.clock ?? (() => performance.now());
  const pause = opts.pause ?? (() => new Promise<void>((r) => setTimeout(r, 0)));
  const budget = opts.budgetMs ?? ANALYSIS_BUDGET_MS;
  const t0 = clock();
  let busy = 0, lastYield = t0, cached = 0;
  const done = new Map<number, Anomaly[]>();
  const todo: { b: Bundle; key: string; sig: string }[] = [];
  for (const b of bundles) {
    const key = `${uid}:${b.chat.id}`;
    const sig = bundleSignature(b, p);
    const hit = cache.get(key);
    if (hit && hit.sig === sig) { done.set(b.chat.id, hit.anomalies); cached++; cacheStats.hits++; }
    else todo.push({ b, key, sig });
  }
  todo.sort((x, y) => y.b.messages.length - x.b.messages.length);
  // La première conversation inclut la mise en route du moteur (compilation à froid) : elle n'entre pas dans la vitesse.
  let partial = false, doneMsgs = 0, workMs = 0, analysedNow = 0, firstMs = 0, firstMsgs = 0;
  for (const { b, key, sig } of todo) {
    const now = clock();
    const spent = now - t0 - busy;
    const rate = analysedNow > 1 ? (workMs - firstMs) / (doneMsgs - firstMsgs) : INITIAL_MS_PER_MESSAGE;
    if (analysedNow > 0 && (spent > budget || spent + rate * b.messages.length > budget)) { partial = true; break; }
    if (now - lastYield > YIELD_EVERY_MS) {
      const before = clock();
      await pause();
      const after = clock();
      busy += after - before; // le temps passé chez les autres requêtes ne compte pas dans notre budget
      lastYield = after;
    }
    const w0 = clock();
    const anomalies = analyzeConversation(b, p);
    const w = clock() - w0, n = Math.max(1, b.messages.length);
    workMs += w;
    doneMsgs += n;
    if (analysedNow === 0) { firstMs = w; firstMsgs = n; }
    analysedNow++;
    cacheStats.misses++;
    remember(key, { sig, anomalies });
    done.set(b.chat.id, anomalies);
  }
  const results: ConvResult[] = [];
  for (const b of bundles) {
    const anomalies = done.get(b.chat.id);
    if (!anomalies) continue;
    const ai_days: Record<string, number> = {};
    let ai = 0;
    for (const m of b.messages) {
      if (m.role !== "ai" || m.at < p.start || m.at >= p.end) continue;
      ai++;
      const d = m.at.slice(0, 10);
      ai_days[d] = (ai_days[d] ?? 0) + 1;
    }
    results.push({ chat_id: b.chat.id, ai_messages: ai, ai_days, anomalies });
  }
  return { results, analysed: results.length, total: bundles.length, partial, cached, analysis_ms: Math.round(clock() - t0 - busy) };
}

// ---------- Requêtes simultanées ----------
const running = new Map<string, Promise<unknown>>();
const heavyByUser = new Map<string, number>();
let heavyTotal = 0;

export class Busy extends Error {}

/**
 * Exécute un calcul lourd sous verrou.
 *   * Même clé déjà en cours (même compte, même action, même période) : le résultat est partagé.
 *   * Autre calcul lourd du même compte en cours, ou instance déjà occupée par deux calculs : refus explicite (Busy).
 */
export async function guarded<T>(uid: string, key: string, f: () => Promise<T>): Promise<T> {
  const full = `${uid}:${key}`;
  const same = running.get(full);
  if (same) return same as Promise<T>;
  if ((heavyByUser.get(uid) ?? 0) > 0) throw new Busy("Une autre analyse Qualité IA est déjà en cours pour ton compte : réessaie dans quelques secondes.");
  if (heavyTotal >= MAX_HEAVY_PER_INSTANCE) throw new Busy("Le serveur termine d'autres analyses Qualité IA : réessaie dans quelques secondes.");
  heavyByUser.set(uid, 1);
  heavyTotal++;
  const job = (async () => {
    try { return await f(); }
    finally { heavyByUser.delete(uid); heavyTotal--; running.delete(full); }
  })();
  running.set(full, job);
  return job;
}

/** Période alignée : fin = début de la tranche de 5 min suivante + 1 min (aucun message ne peut être plus récent). */
export function alignedPeriod(days: number, now = Date.now()): Period {
  const base = Math.floor(now / PERIOD_STEP_MS) * PERIOD_STEP_MS;
  return { start: new Date(base - days * 864e5).toISOString(), end: new Date(base + PERIOD_STEP_MS + 60_000).toISOString() };
}
