// Relais IA V6 — Qualité IA : actions du tableau de bord (service role, propriétaire uniquement).
//
// Garanties :
//   * Chaque requête est limitée au compte connecté (user_id = uid) : aucune donnée d'un autre compte n'est lue ni écrite.
//   * Aucune conversation n'est modifiée : l'analyse lit, puis enregistre seulement ses résultats (anomalies, analyses).
//   * Aucun message n'est envoyé, aucun appel IA n'est fait (règles déterministes ; laboratoire sans modèle).
//   * Les corrections restent dans la bibliothèque : jamais injectées dans le prompt de production.
//   * Chaque décision (statut d'anomalie, correction, analyse, simulation, suggestion consultée) est journalisée.
import { db, json, loadAccount } from "./core.ts";
import { type Anomaly, type Bundle, NOT_MEASURED, type Period, RULES, RULESET } from "../quality/rules.ts";
import { DIMENSIONS, SAFETY_CAP, SEVERITY_WEIGHT, CERTAINTY_WEIGHT } from "../quality/score.ts";
import { interventionFor, sortInterventions } from "../quality/intervention.ts";
import { liveAlerts, qualityMetrics, usageMetrics } from "../quality/metrics.ts";
import { HARD_SCENARIOS, simulate, validateSimInput } from "../quality/simulate.ts";
import { minimise } from "../quality/privacy.ts";
import { regressionCheck } from "../quality/regression.ts";
import { alignedPeriod, analyseWithBudget, ANALYSIS_BUDGET_MS, Busy, guarded } from "../quality/guard.ts";
import { validateClaims } from "../worker/actions.ts";
import { qualityFix, classifyIntent } from "../worker/v4.ts";
import { parsePrice } from "../worker/budget.ts";

const DAY = 864e5;
const PAGE = 1000;
export const MAX_DAYS = 14;
// Au-delà, l'analyse (≈ 0,15 ms par message mesuré hors production) risquerait de dépasser le temps CPU d'une Edge Function.
export const MAX_ANALYSED_MESSAGES = 10_000;
export const MAX_ROWS = 20_000;
const CONTEXT_DAYS = 7;
const RUN_COOLDOWN_MS = 60_000;
const STATUSES = ["open", "in_progress", "fixed", "false_positive"];

async function paged<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, max = MAX_ROWS): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < max; from += PAGE) {
    const { data, error } = await q(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

export function daysFrom(body: any): number {
  return Math.min(MAX_DAYS, Math.max(1, Math.floor(Number(body?.days) || 7)));
}
/** Période alignée sur 5 minutes (voir guard.ts) : deux demandes rapprochées réutilisent les mêmes calculs. */
export function periodFrom(body: any, now = Date.now()): Period {
  return alignedPeriod(daysFrom(body), now);
}

async function audit(uid: string, entity: string, entityId: number | null, action: string, detail: Record<string, unknown> = {}) {
  const { error } = await db.from("quality_audit_log").insert({ user_id: uid, actor: uid, entity, entity_id: entityId, action, detail });
  if (error) console.error("quality_audit_log", error.message);
}

/** Charge les conversations du compte ayant eu de l'activité IA dans la période (contexte : 7 jours avant). */
class TooLarge extends Error {}
const tooLargeMessage = (n: number) =>
  `Analyse trop volumineuse : ${n.toLocaleString("fr-FR")} messages à lire (avec les 7 jours de contexte), pour une limite de ${MAX_ANALYSED_MESSAGES.toLocaleString("fr-FR")}. Choisis une période plus courte (24 h ou 7 jours).`;
async function loadBundles(uid: string, p: Period): Promise<Bundle[]> {
  const ctxStart = new Date(Date.parse(p.start) - CONTEXT_DAYS * DAY).toISOString();
  // Comptage préalable côté base : au-delà de la limite, rien n'est chargé ni analysé.
  const { count, error: countErr } = await db.from("messages").select("id", { count: "exact", head: true }).eq("user_id", uid).gte("created_at", ctxStart).lt("created_at", p.end);
  if (countErr) throw new Error(countErr.message);
  if ((count ?? 0) > MAX_ANALYSED_MESSAGES) throw new TooLarge(tooLargeMessage(count ?? 0));
  const [msgs, replies, actions, chats, pays, manual, links] = await Promise.all([
    paged<any>((a, b) => db.from("messages").select("id,chat_id,role,text,created_at").eq("user_id", uid).gte("created_at", ctxStart).lt("created_at", p.end).order("id").range(a, b), MAX_ANALYSED_MESSAGES + 1),
    paged<any>((a, b) => db.from("replies").select("id,chat_id,status,error,created_at,sent_at").eq("user_id", uid).gte("created_at", p.start).lt("created_at", p.end).in("status", ["unconfirmed", "failed"]).order("id").range(a, b)),
    paged<any>((a, b) => db.from("conversation_actions").select("id,chat_id,reply_id,action,status,created_at,error").eq("user_id", uid).gte("created_at", ctxStart).lt("created_at", p.end).order("id").range(a, b)),
    paged<any>((a, b) => db.from("chats").select("id,title,contact_status,ai_suspended,ai_suspended_at,do_not_contact,do_not_contact_at,commercial_optout,commercial_optout_at,handoff_open,handoff_at").eq("user_id", uid).order("id").range(a, b)),
    paged<any>((a, b) => db.from("payments").select("chat_id,confirmed_at").eq("user_id", uid).eq("status", "confirmed").not("confirmed_at", "is", null).order("id").range(a, b)),
    // Même définition que le worker : paiements confirmés + ventes manuelles saisies dans le CRM.
    paged<any>((a, b) => db.from("crm_manual_sales").select("chat_id,created_at").eq("user_id", uid).order("id").range(a, b)),
    db.from("links").select("url,price_label").eq("user_id", uid).eq("active", true),
  ]);
  if (msgs.length > MAX_ANALYSED_MESSAGES) throw new TooLarge(tooLargeMessage(msgs.length));
  const unpriced = (links.data ?? []).filter((l: any) => !String(l.price_label ?? "").trim()).map((l: any) => String(l.url));
  const by = <T extends { chat_id: number }>(xs: T[]) => { const m = new Map<number, T[]>(); for (const x of xs) m.set(x.chat_id, [...(m.get(x.chat_id) ?? []), x]); return m; };
  const M = by(msgs), R = by(replies), A = by(actions), P = by([...pays, ...manual.map((x: any) => ({ chat_id: x.chat_id, confirmed_at: x.created_at }))]);
  const active = new Set<number>([...msgs.filter((m: any) => m.created_at >= p.start).map((m: any) => m.chat_id), ...replies.map((r: any) => r.chat_id), ...actions.filter((a: any) => a.created_at >= p.start).map((a: any) => a.chat_id)]);
  return chats.filter((c: any) => active.has(c.id)).map((c: any) => ({
    chat: c,
    messages: (M.get(c.id) ?? []).map((m: any) => ({ id: m.id, role: m.role, text: String(m.text ?? ""), at: m.created_at })),
    replies: R.get(c.id) ?? [],
    actions: A.get(c.id) ?? [],
    confirmedPayments: (P.get(c.id) ?? []).map((x: any) => x.confirmed_at),
    unpricedLinks: unpriced,
  }));
}

async function statusMap(uid: string): Promise<Map<string, string>> {
  const rows = await paged<any>((a, b) => db.from("quality_anomalies").select("fingerprint,status").eq("user_id", uid).order("id").range(a, b));
  return new Map(rows.map((r: any) => [r.fingerprint, r.status]));
}

const GRID = {
  ruleset: RULESET,
  dimensions: DIMENSIONS,
  severity_weight: SEVERITY_WEIGHT,
  certainty_weight: CERTAINTY_WEIGHT,
  safety_cap: SAFETY_CAP,
  rules: Object.fromEntries(Object.entries(RULES).map(([k, r]) => [k, { category: r.category, severity: r.severity, certainty: r.certainty, label: r.label }])),
  not_measured: NOT_MEASURED,
  disclaimer: "Score calculé par des règles automatiques et reproductibles (règles v1). Ce n'est pas une évaluation humaine : les anomalies « supposées » sont à vérifier.",
};

const partialMessage = (analysed: number, total: number) =>
  `Analyse progressive : ${analysed} conversation(s) sur ${total} analysées dans la limite de temps de calcul. Les suivantes seront analysées à la prochaine demande.`;

/** Vue d'ensemble : chargement (E/S), analyse sous budget de temps, agrégats. Aucune écriture, aucun appel IA. */
async function overview(uid: string, days: number) {
  const t0 = Date.now();
  const now = Date.now();
  const p = alignedPeriod(days, now);
  const day = new Date(now - DAY).toISOString();
  const [bundles, statuses, account, usage, timings, funnel, runs, openUnconfirmed, handoffs, openAnoms] = await Promise.all([
    loadBundles(uid, p),
    statusMap(uid),
    loadAccount(uid),
    paged<any>((a, b) => db.from("ai_usage").select("chat_id,tokens_in,tokens_out,estimated_usd,created_at,outcome,error_category").eq("user_id", uid).gte("created_at", p.start).order("id").range(a, b)),
    paged<any>((a, b) => db.from("replies").select("status,claimed_at,sent_at").eq("user_id", uid).eq("status", "sent").gte("created_at", p.start).order("id").range(a, b)),
    paged<any>((a, b) => db.from("funnel_events").select("kind,detail").eq("user_id", uid).gte("created_at", day).in("kind", ["claim_blocked", "quality_fix", "ai_failure"]).order("id").range(a, b)),
    db.from("quality_runs").select("id,created_at,period_start,period_end,ruleset,conversations,ai_messages,scores").eq("user_id", uid).order("created_at", { ascending: false }).limit(30),
    db.from("replies").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("status", "unconfirmed").not("error", "ilike", "Vérifié manuellement%"),
    db.from("chats").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("handoff_open", true),
    db.from("quality_anomalies").select("id", { count: "exact", head: true }).eq("user_id", uid).in("status", ["open", "in_progress"]),
  ]);
  const load_ms = Date.now() - t0;
  const a = await analyseWithBudget(uid, bundles, p);
  const analysis = { analysed: a.analysed, total: a.total, cached: a.cached, analysis_ms: a.analysis_ms, budget_ms: ANALYSIS_BUDGET_MS, load_ms };
  // Résultat incomplet : aucun score n'est renvoyé (il serait faux), seulement l'avancement.
  if (a.partial) return { partial: true, period: p, analysis, message: partialMessage(a.analysed, a.total), computed_ms: Date.now() - t0 };
  const results = a.results;
  const q = qualityMetrics(results, (fp) => statuses.get(fp));
  const cap = account?.settings?.ai_daily_max_calls ?? null;
  const priced = !!parsePrice(account?.settings?.ai_price_per_mtok ?? null);
  const u = usageMetrics(usage, timings, { now, cap: cap === null ? null : Number(cap), priced });
  const interventions = sortInterventions(bundles.map((b) => interventionFor(b, now)).filter((x) => x !== null) as any);
  const repetitionIssues = ["near_duplicate", "repeated_sentence", "exact_repeat"];
  const day24 = new Date(now - DAY).toISOString();
  const alerts = liveAlerts({
    refusedActions24h: bundles.flatMap((b) => b.actions).filter((x) => x.status === "refused" && x.created_at >= day24).length,
    claimBlocked24h: funnel.filter((f: any) => f.kind === "claim_blocked").length,
    providerErrors24h: usage.filter((r: any) => r.error_category === "call_failed" && r.created_at >= day24).length,
    unconfirmedOpen: openUnconfirmed.count ?? 0,
    repetitionsBlocked24h: funnel.filter((f: any) => f.kind === "quality_fix" && (f.detail?.issues ?? []).some((i: string) => repetitionIssues.includes(i))).length,
    handoffsOpen: handoffs.count ?? 0,
    todayCalls: u.today_calls, cap: u.daily_cap,
    suspendedReplies24h: results.flatMap((r) => r.anomalies).filter((x) => x.kind === "reply_despite_suspension" && x.occurred_at >= day24).length,
  });
  const titles = new Map(bundles.map((b) => [b.chat.id, b.chat.title ?? null]));
  return {
    period: p, grid: GRID, score: q.score, metrics: { ...q.metrics, interventions: { value: interventions.length }, open_anomalies: { value: openAnoms.count ?? 0 } },
    trend: q.trend, runs: runs.data ?? [], usage: u, alerts,
    interventions: interventions.slice(0, 100).map((i) => ({ ...i, title: titles.get(i.chat_id) ?? null })),
    pending_detected: results.reduce((s, r) => s + r.anomalies.filter((x) => !statuses.has(x.fingerprint)).length, 0),
    analysis,
    computed_ms: Date.now() - t0,
  };
}

/** Analyse enregistrée : réutilise les conversations déjà analysées (cache) ; jamais d'enregistrement partiel. */
async function saveRun(uid: string, days: number): Promise<{ body: Record<string, unknown>; status: number }> {
  const p = alignedPeriod(days);
  const bundles = await loadBundles(uid, p);
  const a = await analyseWithBudget(uid, bundles, p);
  if (a.partial) {
    return { status: 503, body: { error: `${partialMessage(a.analysed, a.total)} Rien n'a été enregistré : réessaie dans un instant, l'analyse reprendra où elle s'est arrêtée.`, partial: true, analysis: { analysed: a.analysed, total: a.total } } };
  }
  const results = a.results;
  const statuses = await statusMap(uid);
  const q = qualityMetrics(results, (fp) => statuses.get(fp));
  const { data: run, error: runErr } = await db.from("quality_runs").insert({
    user_id: uid, created_by: uid, period_start: p.start, period_end: p.end, ruleset: RULESET,
    conversations: q.score.conversations, ai_messages: q.score.ai_messages,
    scores: { global: q.score.global, dims: q.score.dims }, totals: { anomalies: q.score.anomalies, confirmed: q.score.confirmed, suspected: q.score.suspected, by_severity: q.score.by_severity, by_category: q.score.by_category },
  }).select("id").single();
  if (runErr || !run) return { status: 500, body: { error: "Enregistrement de l'analyse impossible" } };
  const fresh = results.flatMap((r) => r.anomalies).filter((x) => !statuses.has(x.fingerprint));
  let inserted = 0;
  for (let i = 0; i < fresh.length; i += 500) {
    const rows = fresh.slice(i, i + 500).map((x: Anomaly) => ({ user_id: uid, run_id: run.id, ...x }));
    // Conflit sur l'empreinte : l'anomalie existe déjà (et garde son statut) → ignorée.
    const { error, count } = await db.from("quality_anomalies").upsert(rows, { onConflict: "user_id,fingerprint", ignoreDuplicates: true, count: "exact" });
    if (error) { console.error("quality_anomalies", error.message); return { status: 500, body: { error: "Enregistrement des anomalies impossible" } }; }
    inserted += count ?? rows.length;
  }
  await audit(uid, "run", run.id, "run", { period_days: days, new_anomalies: inserted, ruleset: RULESET });
  return { status: 200, body: { ok: true, run_id: run.id, new_anomalies: inserted, score: q.score.global, conversations: q.score.conversations } };
}

export async function handleQuality(action: string, body: any, uid: string): Promise<Response | null> {
  try {
    return await route(action, body, uid);
  } catch (e) {
    if (e instanceof TooLarge) return json({ error: e.message, too_large: true }, 413);
    if (e instanceof Busy) return json({ error: e.message, busy: true }, 429);
    throw e;
  }
}

async function route(action: string, body: any, uid: string): Promise<Response | null> {
  switch (action) {
    // ---------- Vue d'ensemble : indicateurs calculés à la demande, sans écriture ni appel IA ----------
    case "quality_overview": {
      const days = daysFrom(body);
      // Même compte, même période déjà en cours : le calcul est partagé, pas refait.
      return json(await guarded(uid, `overview:${days}`, () => overview(uid, days)));
    }

    // ---------- Analyse enregistrée : anomalies conservées (statut existant jamais écrasé) + historique du score ----------
    case "quality_run": {
      const { data: last } = await db.from("quality_runs").select("created_at").eq("user_id", uid).order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (last && Date.now() - Date.parse(last.created_at) < RUN_COOLDOWN_MS) return json({ error: "Une analyse vient d'être lancée : réessaie dans une minute." }, 429);
      const days = daysFrom(body);
      const out = await guarded(uid, `run:${days}`, () => saveRun(uid, days));
      return json(out.body, out.status);
    }


    // ---------- Centre d'anomalies : changement de statut journalisé ----------
    case "quality_anomaly_update": {
      const id = Number(body.id);
      const status = String(body.status ?? "");
      if (!Number.isSafeInteger(id) || !STATUSES.includes(status)) return json({ error: "Anomalie ou statut invalide" }, 400);
      const note = String(body.note ?? "").slice(0, 300);
      const { data: a } = await db.from("quality_anomalies").select("id,status").eq("id", id).eq("user_id", uid).maybeSingle();
      if (!a) return json({ error: "Anomalie introuvable" }, 404);
      if (a.status === status) return json({ ok: true, unchanged: true });
      const { data: upd, error } = await db.from("quality_anomalies").update({ status, updated_at: new Date().toISOString() })
        .eq("id", id).eq("user_id", uid).eq("status", a.status).select("id");
      if (error) return json({ error: "Mise à jour impossible" }, 500);
      if (!upd?.length) return json({ error: "L'anomalie a été modifiée entre-temps : recharge la page." }, 409);
      await audit(uid, "anomaly", id, "status", { from: a.status, to: status, note });
      return json({ ok: true });
    }

    case "quality_anomaly_history": {
      const id = Number(body.id);
      if (!Number.isSafeInteger(id)) return json({ error: "Anomalie invalide" }, 400);
      const { data } = await db.from("quality_audit_log").select("action,detail,created_at").eq("user_id", uid).eq("entity", "anomaly").eq("entity_id", id).order("created_at", { ascending: false }).limit(50);
      return json({ history: data ?? [] });
    }

    // ---------- Correction assistée : explication + proposition déterministe (aucun appel IA, aucun envoi) ----------
    case "quality_suggest": {
      const id = Number(body.anomaly_id);
      if (!Number.isSafeInteger(id)) return json({ error: "Anomalie invalide" }, 400);
      const { data: a } = await db.from("quality_anomalies").select("id,chat_id,message_id,kind,description,probable_cause,suggested_fix,evidence").eq("id", id).eq("user_id", uid).maybeSingle();
      if (!a) return json({ error: "Anomalie introuvable" }, 404);
      if (!a.message_id) return json({ ok: true, anomaly: a, bad_reply: null, context: [], proposal: null, explanation: a.probable_cause, rule: a.suggested_fix });
      const { data: m } = await db.from("messages").select("id,chat_id,role,text,created_at").eq("id", a.message_id).eq("user_id", uid).maybeSingle();
      if (!m) return json({ error: "Message introuvable" }, 404);
      const [{ data: before }, { data: recentAi }, { data: chat }] = await Promise.all([
        db.from("messages").select("role,text,created_at").eq("chat_id", m.chat_id).eq("user_id", uid).lt("created_at", m.created_at).order("created_at", { ascending: false }).limit(6),
        db.from("messages").select("text").eq("chat_id", m.chat_id).eq("user_id", uid).eq("role", "ai").lt("created_at", m.created_at).order("created_at", { ascending: false }).limit(10),
        db.from("chats").select("title").eq("id", m.chat_id).eq("user_id", uid).maybeSingle(),
      ]);
      const ctx = (before ?? []).reverse();
      const lastContact = [...ctx].reverse().find((x: any) => x.role === "contact");
      const claims = validateClaims(String(m.text ?? ""), { photoAttached: false, videoAttached: false, linkInThisMessage: /https?:\/\//.test(m.text ?? ""), paymentConfirmed: false, realSendFailure: false });
      const fixed = qualityFix(claims.text, (recentAi ?? []).map((x: any) => String(x.text ?? "")), { maxEmojis: 1, maxChars: 280 });
      await audit(uid, "suggestion", id, "view", { kind: a.kind });
      return json({
        ok: true, anomaly: a,
        bad_reply: m.text,
        // Contexte affiché au propriétaire seulement (ses propres données) ; rien n'est stocké tant qu'il ne valide pas.
        context: ctx.map((x: any) => ({ role: x.role, text: String(x.text ?? "").slice(0, 400) })),
        intent: lastContact ? classifyIntent(String(lastContact.text ?? "")).intent : null,
        explanation: `${RULES[a.kind]?.label ?? a.kind} — ${a.probable_cause ?? ""}`.trim(),
        rule: a.suggested_fix,
        proposal: fixed.text ?? "",
        proposal_note: claims.violations.length || fixed.issues.length
          ? `Base proposée : la réponse d'origine nettoyée par les protections (${[...claims.violations, ...fixed.issues].join(", ")}). À réécrire si elle ne convient pas.`
          : "Aucune correction automatique possible : écris la réponse recommandée.",
        situation_default: lastContact ? minimise(lastContact.text, chat?.title) : "",
      });
    }

    // ---------- Bibliothèque : enregistrer / valider / rejeter une correction (minimisée, journalisée) ----------
    case "quality_correction_save": {
      const status = ["draft", "validated", "rejected"].includes(body.status) ? body.status : "draft";
      let title: string | null = null;
      let chatId: number | null = null, messageId: number | null = null, anomalyId: number | null = null;
      if (body.anomaly_id != null) {
        const { data: a } = await db.from("quality_anomalies").select("id,chat_id,message_id").eq("id", Number(body.anomaly_id)).eq("user_id", uid).maybeSingle();
        if (!a) return json({ error: "Anomalie introuvable" }, 404);
        anomalyId = a.id; chatId = a.chat_id; messageId = a.message_id;
        if (chatId) { const { data: c } = await db.from("chats").select("title").eq("id", chatId).eq("user_id", uid).maybeSingle(); title = c?.title ?? null; }
      }
      const clean = (v: unknown, max: number) => minimise(String(v ?? ""), title, max);
      const row = {
        situation: clean(body.situation, 600), contact_intent: String(body.contact_intent ?? "").slice(0, 60) || null,
        bad_reply: clean(body.bad_reply, 600), recommended_reply: clean(body.recommended_reply, 600),
        rule: String(body.rule ?? "").trim().slice(0, 300), explanation: String(body.explanation ?? "").trim().slice(0, 800) || null,
      };
      if (!row.situation || !row.bad_reply || !row.recommended_reply || !row.rule) return json({ error: "Situation, mauvaise réponse, réponse recommandée et règle sont obligatoires." }, 400);
      const now = new Date().toISOString();
      const validated = status === "validated" ? { validated_at: now, validated_by: uid } : { validated_at: null, validated_by: null };
      if (body.id != null) {
        const id = Number(body.id);
        const { data: cur } = await db.from("quality_corrections").select("id,status").eq("id", id).eq("user_id", uid).maybeSingle();
        if (!cur) return json({ error: "Correction introuvable" }, 404);
        const { error } = await db.from("quality_corrections").update({ ...row, status, ...validated, updated_at: now }).eq("id", id).eq("user_id", uid);
        if (error) return json({ error: "Enregistrement impossible" }, 500);
        await audit(uid, "correction", id, "update", { from: cur.status, to: status });
        return json({ ok: true, id });
      }
      const { data: ins, error } = await db.from("quality_corrections").insert({
        user_id: uid, chat_id: chatId, message_id: messageId, anomaly_id: anomalyId, source: body.source === "rules" ? "rules" : "owner", status, ...row, ...validated,
      }).select("id").single();
      if (error || !ins) return json({ error: "Enregistrement impossible" }, 500);
      await audit(uid, "correction", ins.id, "create", { status, anomaly_id: anomalyId });
      return json({ ok: true, id: ins.id });
    }

    // ---------- Non-régression : chaque correction validée rejouée dans le vrai moteur (simulation) ----------
    case "quality_regression": {
      const { data } = await db.from("quality_corrections").select("id,situation,bad_reply,recommended_reply,rule").eq("user_id", uid).eq("status", "validated").order("id").limit(100);
      // Rejeu borné dans le temps : les cas non rejoués sont signalés, jamais comptés comme réussis.
      const out = await guarded(uid, "regression", async () => {
        const res: any[] = [];
        const t0 = performance.now();
        for (const c of data ?? []) {
          if (performance.now() - t0 > ANALYSIS_BUDGET_MS) { res.push({ id: c.id, pass: null, skipped: true, detail: "Non rejoué : limite de temps atteinte, relance le rejeu." }); continue; }
          res.push({ id: c.id, ...(await regressionCheck(c, Date.now())) });
        }
        return res;
      });
      await audit(uid, "simulation", null, "regression", { cases: out.length, failed: out.filter((x) => x.pass === false).length, skipped: out.filter((x) => x.skipped).length });
      return json({ ok: true, results: out });
    }

    // ---------- Laboratoire : simulation sans Telegram, sans modèle, sans écriture ----------
    case "quality_simulate": {
      const versions = Array.isArray(body.candidates) ? body.candidates.slice(0, 2) : [body.candidate];
      const parsed = validateSimInput({ messages: body.messages, candidate: versions[0], options: body.options });
      if (!parsed.ok) return json({ error: parsed.error }, 400);
      const account = await loadAccount(uid);
      const price = parsePrice(account?.settings?.ai_price_per_mtok ?? null);
      const { data: avg } = await db.from("ai_usage").select("tokens_in,tokens_out").eq("user_id", uid).eq("outcome", "ok").gt("tokens_in", 0)
        .gte("created_at", new Date(Date.now() - 7 * DAY).toISOString()).order("id", { ascending: false }).limit(200);
      const avgTokens = avg?.length ? { in: avg.reduce((s: number, r: any) => s + Number(r.tokens_in), 0) / avg.length, out: avg.reduce((s: number, r: any) => s + Number(r.tokens_out), 0) / avg.length } : null;
      const results = [];
      for (const cand of versions) {
        results.push(await simulate({ ...parsed.input, candidate: String(cand ?? "").slice(0, 600) }, { now: Date.now(), price, avgTokens }));
      }
      // Journal : taille du scénario seulement, jamais son contenu.
      await audit(uid, "simulation", null, "simulate", { messages: parsed.input.messages.length, versions: results.length, options: Object.keys(parsed.input.options ?? {}) });
      return json({ ok: true, results, cost_basis: avgTokens ? { avg_tokens_in: Math.round(avgTokens.in), avg_tokens_out: Math.round(avgTokens.out), priced: !!price } : null });
    }

    case "quality_scenarios":
      return json({ scenarios: HARD_SCENARIOS });

    default:
      return null;
  }
}
