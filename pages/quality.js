// Intelligence artificielle → Qualité IA : score, anomalies, intervention, corrections, laboratoire, coûts.
// Lecture : tables Qualité IA via RLS (propriétaire seulement). Décisions : API serveur, toutes journalisées.
// Rien ici n'envoie de message, ne modifie une conversation ni ne change le prompt de production.
import { sb, state, q, api, fail } from "../core.js";
import { $, $$, esc, icon, toast, nf, fmtDate, pageHeader, tabs, statCard, emptyState, loadingState, errorState, alertBox, badge, dataTable, busy, modal, segmented, bindSegmented } from "../ui.js";
import { viewQuality as viewStyleExamples } from "./ai.js";

const TABS = [["synthese", "Synthèse"], ["anomalies", "Anomalies"], ["intervention", "Intervention nécessaire"], ["corrections", "Corrections"], ["laboratoire", "Laboratoire"], ["couts", "Coûts & performance"], ["exemples", "Exemples de style"]];
const SEV = { critical: ["Critique", "err"], high: ["Élevée", "err"], medium: ["Moyenne", "warn"], low: ["Faible", ""] };
const STATUS = { open: "Non traitée", in_progress: "En cours", fixed: "Corrigée", false_positive: "Faux positif" };
const CERT = { confirmed: ["Confirmée", "ok"], suspected: ["Supposée", "info"] };
const CAT = { comprehension: "Compréhension", naturel: "Naturel", coherence: "Mémoire & cohérence", actions: "Fiabilité des actions", commercial: "Pertinence commerciale", securite: "Sécurité" };
const usd = (x) => x === null || x === undefined ? "non mesurable" : `${Number(x).toLocaleString("fr-FR", { maximumFractionDigits: 6 })} $`;
const pctTxt = (m) => m?.value === null || m?.value === undefined ? "non mesurable" : `${String(m.value).replace(".", ",")} %`;
const chatLink = (id, label = "Ouvrir la conversation") => id ? `<a href="#/app/conversations" data-chat="${Number(id)}">${esc(label)}</a>` : "—";
const bindChatLinks = (root) => $$("[data-chat]", root).forEach((a) => a.addEventListener("click", () => { state.selectedChat = Number(a.dataset.chat); }));
// 24 h par défaut : l'analyse la plus légère s'affiche d'abord ; 7 et 14 jours sont chargés à la demande.
let days = 1;

export async function viewAiQuality(main, tab) {
  const t = TABS.some(([k]) => k === tab) ? tab : "synthese";
  window.relaisCrumb?.(TABS.find(([k]) => k === t)[1]);
  main.innerHTML = `${pageHeader("Qualité IA", "Contrôle de la qualité des réponses de l'IA : règles automatiques, décisions du propriétaire, simulations sans envoi.")}
    ${tabs(TABS, t, "#/app/qualite", "Sections de la qualité IA")}<div id="qa-body">${loadingState()}</div>`;
  const body = $("#qa-body");
  const run = { synthese: tabSummary, anomalies: tabAnomalies, intervention: tabIntervention, corrections: tabCorrections, laboratoire: tabLab, couts: tabCosts, exemples: viewStyleExamples }[t];
  try { await run(body); }
  catch (e) {
    body.innerHTML = errorState(/quality_|relation|does not exist/i.test(e.message || "") ? "Le module Qualité IA n'est pas encore installé sur le serveur (migration et fonction API à déployer)." : (e.message || String(e)), "qa-retry");
    $("#qa-retry")?.addEventListener("click", () => window.relaisRender());
  }
}

// ---------- Synthèse ----------
let overviewCache = null;
// Analyse progressive : si le serveur atteint sa limite de temps, il renvoie l'avancement et garde en mémoire les
// conversations déjà analysées ; la demande suivante reprend la suite. Arrêt si plus rien n'avance.
async function loadOverview(force = false, onProgress = null) {
  if (!force && overviewCache && overviewCache.days === days && Date.now() - overviewCache.at < 60_000) return overviewCache.data;
  let last = -1;
  for (let attempt = 0; attempt < 6; attempt++) {
    const data = await api("quality_overview", { days });
    if (!data?.partial) { overviewCache = { days, at: Date.now(), data }; return data; }
    onProgress?.(data);
    if (data.analysis.analysed <= last) break;
    last = data.analysis.analysed;
  }
  throw Object.assign(new Error("L'analyse n'a pas pu se terminer dans la limite de temps de calcul du serveur. Choisis une période plus courte (24 h), ou réessaie dans une minute."), { qaLimit: true });
}
const progressHtml = (d) => `<div class="small muted" style="margin:16px 0">${esc(d.message)} (${d.analysis.analysed} / ${d.analysis.total})</div>`;
const periodPicker = () => segmented("qa-days", [["1", "24 h"], ["7", "7 jours"], ["14", "14 jours"]], String(days), "Période analysée");

async function tabSummary(body) {
  let o;
  try { o = await loadOverview(false, (d) => { body.innerHTML = progressHtml(d) + loadingState(); }); }
  catch (e) {
    // Limite de volume, de temps ou analyse déjà en cours : message clair, et le choix de période reste disponible.
    body.innerHTML = `<div class="row" style="margin:8px 0 12px">${periodPicker()}</div>${alertBox("warn", esc(e.message || String(e)))}`;
    bindSegmented($("#qa-days"), (v) => { days = Number(v); window.relaisRender(); });
    return;
  }
  const s = o.score, m = o.metrics;
  const tone = s.global === null ? "" : s.global >= 85 ? "ok" : s.global >= 70 ? "warn" : "err";
  const alerts = o.alerts.map((a) => alertBox(a.level === "critical" ? "err" : a.level === "warning" ? "warn" : "info", `<strong>${esc(a.label)}</strong> : ${nf.format(a.count)}`)).join("");
  body.innerHTML = `<div class="row" style="justify-content:space-between;margin:8px 0 12px">${periodPicker()}
      <div class="row"><span class="small muted">Calculé en ${nf.format(o.computed_ms)} ms${o.analysis ? ` (analyse ${nf.format(o.analysis.analysis_ms)} ms, ${nf.format(o.analysis.cached)} conversation(s) déjà analysée(s) réutilisée(s))` : ""} · ${nf.format(o.pending_detected)} anomalie(s) non enregistrée(s)</span>
      <button type="button" class="btn-sm" id="qa-run">${icon("refresh")}Enregistrer l'analyse</button></div></div>
    ${alerts}
    <div class="stats-grid">
      ${statCard({ label: "Qualité globale (règles v1)", value: s.global === null ? "non mesurable" : `${String(s.global).replace(".", ",")} / 100`, sub: `${nf.format(s.conversations)} conversation(s), ${nf.format(s.ai_messages)} message(s) IA`, tone, ic: "sparkle" })}
      ${statCard({ label: "Anomalies détectées", value: nf.format(s.anomalies), sub: `${nf.format(s.confirmed)} confirmée(s) · ${nf.format(s.suspected)} supposée(s)`, tone: s.by_severity.critical ? "err" : s.anomalies ? "warn" : "ok", href: "#/app/qualite/anomalies", ic: "alert" })}
      ${statCard({ label: "Intervention nécessaire", value: nf.format(m.interventions.value), tone: m.interventions.value ? "warn" : "ok", href: "#/app/qualite/intervention", ic: "hand" })}
      ${statCard({ label: "Taux d'incohérence", value: pctTxt(m.incoherent_rate), sub: "conversations avec une anomalie de mémoire", ic: "brain" })}
      ${statCard({ label: "Réponses répétitives", value: nf.format(m.repetitive_replies.value), sub: m.repetitive_rate.value === null ? "" : `${pctTxt(m.repetitive_rate)} des messages IA`, ic: "rows" })}
      ${statCard({ label: "Messages mal compris", value: nf.format(m.misunderstood.value), sub: "signalés par le contact", ic: "chat" })}
      ${statCard({ label: "Photos promises non envoyées", value: nf.format(m.photos_not_sent.value), tone: m.photos_not_sent.value ? "warn" : "", ic: "image" })}
      ${statCard({ label: "Actions bloquées", value: nf.format(m.blocked_actions.value), sub: "arrêtées avant l'envoi", ic: "shield" })}
      ${statCard({ label: "Envois incertains", value: nf.format(m.uncertain_sends.value), tone: m.uncertain_sends.value ? "warn" : "", ic: "clock" })}
      ${statCard({ label: "Consommation NoTrack", value: `${nf.format(o.usage.calls)} appels`, sub: `${usd(o.usage.cost_usd)} · aujourd'hui ${nf.format(o.usage.today_calls)}${o.usage.daily_cap ? " / " + nf.format(o.usage.daily_cap) : ""}`, href: "#/app/qualite/couts", ic: "cpu" })}
    </div>
    <div class="grid-2" style="margin-top:16px">
      <section class="panel"><div class="panel-head"><div><h2>Score par dimension</h2><p>${esc(o.grid.disclaimer)}</p></div></div>
        ${o.grid.dimensions.map((d) => { const v = s.dims[d.key]; return `<div style="margin:10px 0"><div class="row" style="justify-content:space-between"><span>${esc(d.label)}</span><strong>${v === null ? "—" : `${String(v).replace(".", ",")} / ${d.max}`}</strong></div>
          <div class="meter" role="img" aria-label="${esc(d.label)} ${v ?? 0} sur ${d.max}"><div style="width:${v === null ? 0 : Math.round((v / d.max) * 100)}%"></div></div></div>`; }).join("")}
        <details style="margin-top:12px"><summary>Grille de calcul</summary><p class="small">Chaque anomalie retire une part du maximum de sa dimension : critique 100 %, élevée 50 %, moyenne 25 %, faible 10 %. Une anomalie supposée compte pour moitié, un faux positif ne compte pas. Une anomalie de sécurité critique confirmée plafonne la conversation à ${o.grid.safety_cap}/100. Score de la période : moyenne des conversations ayant reçu au moins un message IA.</p>
          <p class="small"><strong>Non mesuré :</strong></p><ul class="small">${o.grid.not_measured.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details></section>
      <section class="panel"><div class="panel-head"><div><h2>Évolution</h2><p>Score quotidien (conversations ayant reçu un message IA ce jour-là).</p></div></div>
        ${o.trend.length ? dataTable({ columns: [
          { label: "Jour", render: (r) => esc(fmtDate(r.day, false)) },
          { label: "Score", render: (r) => r.score === null ? "—" : `<strong>${esc(String(r.score).replace(".", ","))}</strong>` },
          { label: "Conversations", cls: "num", render: (r) => nf.format(r.conversations) },
          { label: "Messages IA", cls: "num", render: (r) => nf.format(r.ai_messages) },
        ], rows: [...o.trend].reverse() }) : emptyState("Aucune donnée", "Aucun message IA sur la période.")}
        ${o.runs.length ? `<p class="small muted" style="margin-top:8px">${nf.format(o.runs.length)} analyse(s) enregistrée(s), dernière le ${esc(fmtDate(o.runs[0].created_at))} : ${o.runs[0].scores?.global ?? "—"} / 100.</p>` : ""}</section>
    </div>`;
  bindSegmented($("#qa-days"), (v) => { days = Number(v); window.relaisRender(); });
  $("#qa-run").addEventListener("click", (e) => busy(e.currentTarget, async () => {
    try { const r = await api("quality_run", { days }); toast(`Analyse enregistrée : ${r.new_anomalies} nouvelle(s) anomalie(s)`); overviewCache = null; window.relaisRender(); } catch (err) { fail(err); }
  }));
}

// ---------- Centre d'anomalies ----------
let filters = { severity: "", status: "open", category: "" };
async function tabAnomalies(body) {
  let query = sb.from("quality_anomalies").select("id,chat_id,message_id,reply_id,kind,category,severity,certainty,occurred_at,description,evidence,probable_cause,suggested_fix,status,chats(title)").order("occurred_at", { ascending: false }).limit(200);
  if (filters.severity) query = query.eq("severity", filters.severity);
  if (filters.status) query = query.eq("status", filters.status);
  if (filters.category) query = query.eq("category", filters.category);
  const rows = await q(query);
  const sel = (id, label, cur, opts) => `<div class="field" style="margin:0"><label for="${id}">${esc(label)}</label><select id="${id}"><option value="">Toutes</option>${Object.entries(opts).map(([k, v]) => `<option value="${k}" ${k === cur ? "selected" : ""}>${esc(Array.isArray(v) ? v[0] : v)}</option>`).join("")}</select></div>`;
  body.innerHTML = `<p class="small muted">Anomalies enregistrées par « Enregistrer l'analyse ». Une anomalie <strong>supposée</strong> vient d'une interprétation du texte : à vérifier avant d'agir.</p>
    <div class="row" style="gap:12px;align-items:flex-end;margin:8px 0 12px">${sel("f-sev", "Gravité", filters.severity, SEV)}${sel("f-status", "Statut", filters.status, STATUS)}${sel("f-cat", "Catégorie", filters.category, CAT)}</div>
    ${dataTable({ caption: "Anomalies", empty: "Aucune anomalie pour ces filtres.", rowAttrs: (r) => `data-id="${r.id}" class="clickable" tabindex="0"`, columns: [
      { label: "Gravité", render: (r) => badge(SEV[r.severity][0], SEV[r.severity][1]) },
      { label: "Type", render: (r) => `<strong>${esc(r.description)}</strong><div class="small muted">${esc(CAT[r.category])} · ${badge(CERT[r.certainty][0], CERT[r.certainty][1])}</div>` },
      { label: "Date", render: (r) => esc(fmtDate(r.occurred_at)) },
      { label: "Conversation", render: (r) => chatLink(r.chat_id, r.chats?.title || "Ouvrir") },
      { label: "Statut", render: (r) => esc(STATUS[r.status]) },
    ], rows })}`;
  [["#f-sev", "severity"], ["#f-status", "status"], ["#f-cat", "category"]].forEach(([s, k]) => $(s).addEventListener("change", (e) => { filters[k] = e.target.value; tabAnomalies(body).catch(fail); }));
  bindChatLinks(body);
  $$("tr[data-id]", body).forEach((tr) => {
    const open = (e) => { if (e.target.closest("a")) return; anomalyDrawer(rows.find((r) => r.id === Number(tr.dataset.id)), () => tabAnomalies(body).catch(fail)); };
    tr.addEventListener("click", open);
    tr.addEventListener("keydown", (e) => { if (e.key === "Enter") open(e); });
  });
}

async function anomalyDrawer(a, refresh) {
  const ev = a.evidence || {};
  const { el, close } = modal({ title: a.description, body: `<dl class="kv">
      <dt>Gravité</dt><dd>${badge(SEV[a.severity][0], SEV[a.severity][1])} ${badge(CERT[a.certainty][0], CERT[a.certainty][1])}</dd>
      <dt>Catégorie</dt><dd>${esc(CAT[a.category])}</dd><dt>Date</dt><dd>${esc(fmtDate(a.occurred_at))}</dd>
      <dt>Conversation</dt><dd>${chatLink(a.chat_id, a.chats?.title || "Ouvrir")}</dd>
      ${a.message_id ? `<dt>Message</dt><dd>n° ${esc(String(a.message_id))}</dd>` : ""}${a.reply_id ? `<dt>Réponse</dt><dd>n° ${esc(String(a.reply_id))}</dd>` : ""}
      <dt>Règle</dt><dd><code>${esc(ev.rule || "")}</code></dd>
      ${ev.excerpt ? `<dt>Preuve</dt><dd>« ${esc(ev.excerpt)} »</dd>` : ""}${ev.context ? `<dt>Message du contact</dt><dd>« ${esc(ev.context)} »</dd>` : ""}
      <dt>Cause probable</dt><dd>${esc(a.probable_cause || "—")}</dd><dt>Correction suggérée</dt><dd>${esc(a.suggested_fix || "—")}</dd></dl>
    <div class="field" style="margin-top:12px"><label for="an-status">Statut</label><select id="an-status">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === a.status ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
    <div class="field"><label for="an-note">Note (facultative)</label><input id="an-note" maxlength="300" autocomplete="off"></div>
    <details id="an-hist"><summary>Historique des décisions</summary><div class="small muted">Chargement…</div></details>`,
    foot: `${a.message_id ? `<button type="button" id="an-improve">${icon("sparkle")}Proposer une meilleure réponse</button>` : ""}<button type="button" data-close>Fermer</button><button type="button" class="btn-primary" id="an-save">Enregistrer le statut</button>` });
  bindChatLinks(el);
  $("#an-hist", el).addEventListener("toggle", async (e) => {
    if (!e.target.open) return;
    try { const h = await api("quality_anomaly_history", { id: a.id });
      $("#an-hist div", el).innerHTML = h.history.length ? `<ul class="list">${h.history.map((x) => `<li>${esc(fmtDate(x.created_at))} : ${esc(STATUS[x.detail?.from] || x.detail?.from || "")} → ${esc(STATUS[x.detail?.to] || x.detail?.to || x.action)}${x.detail?.note ? ` — ${esc(x.detail.note)}` : ""}</li>`).join("")}</ul>` : "Aucune décision enregistrée.";
    } catch (err) { fail(err); }
  });
  $("#an-save", el).addEventListener("click", (e) => busy(e.currentTarget, async () => {
    try { await api("quality_anomaly_update", { id: a.id, status: $("#an-status", el).value, note: $("#an-note", el).value }); toast("Statut enregistré"); close(); refresh(); } catch (err) { fail(err); }
  }));
  $("#an-improve", el)?.addEventListener("click", () => { close(); improveDialog(a, refresh); });
}

// ---------- Correction assistée ----------
async function improveDialog(a, refresh) {
  let s;
  try { s = await api("quality_suggest", { anomaly_id: a.id }); } catch (e) { return fail(e); }
  const { el, close } = modal({ title: "Proposer une meilleure réponse", body: `
    ${alertBox("info", "Rien n'est envoyé et le message d'origine n'est pas modifié. La correction rejoint la bibliothèque des cas validés : elle n'est jamais ajoutée automatiquement au prompt de production.")}
    <p><strong>Pourquoi cette réponse pose problème :</strong> ${esc(s.explanation)}</p>
    ${s.context?.length ? `<details><summary>Contexte (${s.context.length} message(s) précédent(s))</summary><ul class="list small">${s.context.map((m) => `<li><strong>${m.role === "contact" ? "Contact" : m.role === "ai" ? "IA" : "Toi"} :</strong> ${esc(m.text)}</li>`).join("")}</ul></details>` : ""}
    <div class="field"><label>Réponse envoyée</label><div class="panel small" style="margin:0;padding:8px">${esc(s.bad_reply || "")}</div></div>
    <form id="cor-form">
      <div class="field"><label for="cor-sit">Situation (message du contact, masqué)</label><textarea id="cor-sit" rows="2" maxlength="600" required>${esc(s.situation_default || "")}</textarea></div>
      <div class="field"><label for="cor-good">Réponse recommandée</label><textarea id="cor-good" rows="3" maxlength="600" required>${esc(s.proposal || "")}</textarea><p class="small muted">${esc(s.proposal_note || "")}</p></div>
      <div class="field"><label for="cor-rule">Règle à retenir</label><input id="cor-rule" maxlength="300" required value="${esc(s.rule || "")}"></div>
      <div class="field"><label for="cor-exp">Explication (facultative)</label><textarea id="cor-exp" rows="2" maxlength="800">${esc(s.explanation || "")}</textarea></div>
    </form>
    <p class="small muted">Les liens, numéros, adresses, pseudos et le nom du contact sont masqués à l'enregistrement.</p>`,
    foot: `<button type="button" data-close>Annuler</button><button type="button" id="cor-reject">Rejeter</button><button type="button" id="cor-draft">Brouillon</button><button type="button" class="btn-primary" id="cor-validate">Valider comme cas de référence</button>` });
  const save = (status) => async (e) => busy(e.currentTarget, async () => {
    const form = $("#cor-form", el);
    if (status !== "rejected" && !form.reportValidity()) return;
    try {
      await api("quality_correction_save", { anomaly_id: a.id, status, situation: $("#cor-sit", el).value || "—", bad_reply: s.bad_reply || "—", recommended_reply: $("#cor-good", el).value || "—", rule: $("#cor-rule", el).value || "—", explanation: $("#cor-exp", el).value, contact_intent: s.intent });
      toast(status === "validated" ? "Correction validée" : status === "rejected" ? "Correction rejetée" : "Brouillon enregistré"); close(); refresh?.();
    } catch (err) { fail(err); }
  });
  $("#cor-validate", el).addEventListener("click", save("validated"));
  $("#cor-draft", el).addEventListener("click", save("draft"));
  $("#cor-reject", el).addEventListener("click", save("rejected"));
}

// ---------- Intervention nécessaire ----------
async function tabIntervention(body) {
  const o = await loadOverview();
  const P = { critical: ["Prioritaire", "err"], high: ["Élevée", "warn"], medium: ["À surveiller", ""] };
  body.innerHTML = `<p class="small muted">Conversations où tu dois regarder toi-même (période : ${days} jour(s)). Une personne en détresse n'est jamais une opportunité commerciale : aucune offre ne doit lui être faite.</p>
    ${o.interventions.length ? `<ul class="list">${o.interventions.map((i) => `<li><div class="row" style="justify-content:space-between;align-items:flex-start;gap:12px"><div>
        <div class="row" style="gap:8px">${badge(P[i.priority][0], P[i.priority][1])}<strong>${esc(i.title || "Contact")}</strong>${i.commercial_block ? badge("Aucune sollicitation commerciale", "err") : ""}</div>
        <ul class="small" style="margin:6px 0 0">${i.reasons.map((r) => `<li>${esc(r.label)}${r.count > 1 ? ` (${r.count})` : ""} — ${esc(fmtDate(r.last_at))}</li>`).join("")}</ul></div>
        <div>${chatLink(i.chat_id)}</div></div></li>`).join("")}</ul>` : emptyState("Aucune intervention nécessaire", "Aucune conversation ne demande ton attention sur la période.", "", "checkCircle")}`;
  bindChatLinks(body);
}

// ---------- Bibliothèque de corrections ----------
async function tabCorrections(body) {
  const rows = await q(sb.from("quality_corrections").select("id,situation,contact_intent,bad_reply,recommended_reply,rule,explanation,status,created_at,validated_at,anomaly_id").order("created_at", { ascending: false }).limit(200));
  const S = { draft: ["Brouillon", ""], validated: ["Validée", "ok"], rejected: ["Rejetée", "err"] };
  body.innerHTML = `<div class="row" style="justify-content:space-between;margin:8px 0 12px"><p class="small muted" style="margin:0">Cas validés par toi (apprentissage supervisé). Données minimisées. Ils servent de tests de non-régression et ne modifient jamais le prompt automatiquement.</p>
      <button type="button" class="btn-sm" id="cor-regress">${icon("play")}Rejouer les cas validés</button></div><div id="cor-res"></div>
    ${dataTable({ caption: "Corrections", empty: "Aucune correction. Ouvre une anomalie puis « Proposer une meilleure réponse ».", rowAttrs: (r) => `data-id="${r.id}"`, columns: [
      { label: "Situation", render: (r) => `${esc(r.situation)}${r.contact_intent ? `<div class="small muted">Intention : ${esc(r.contact_intent)}</div>` : ""}` },
      { label: "Mauvaise réponse", render: (r) => `<span class="small">${esc(r.bad_reply)}</span>` },
      { label: "Réponse recommandée", render: (r) => `<span class="small">${esc(r.recommended_reply)}</span>` },
      { label: "Règle", render: (r) => `<span class="small">${esc(r.rule)}</span>` },
      { label: "Statut", render: (r) => `${badge(S[r.status][0], S[r.status][1])}${r.validated_at ? `<div class="small muted">${esc(fmtDate(r.validated_at, false))}</div>` : ""}` },
      { label: "", render: (r) => r.status === "validated" ? `<button type="button" class="btn-sm" data-act="reject">Retirer</button>` : `<button type="button" class="btn-sm" data-act="validate">Valider</button>` },
    ], rows })}`;
  $$("tr[data-id]", body).forEach((tr) => $("[data-act]", tr)?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    const r = rows.find((x) => x.id === Number(tr.dataset.id));
    try { await api("quality_correction_save", { id: r.id, status: e.currentTarget.dataset.act === "validate" ? "validated" : "rejected", situation: r.situation, bad_reply: r.bad_reply, recommended_reply: r.recommended_reply, rule: r.rule, explanation: r.explanation, contact_intent: r.contact_intent }); toast("Correction mise à jour"); tabCorrections(body).catch(fail); } catch (err) { fail(err); }
  })));
  $("#cor-regress").addEventListener("click", (e) => busy(e.currentTarget, async () => {
    try { const r = await api("quality_regression");
      const ko = r.results.filter((x) => x.pass === false), skipped = r.results.filter((x) => x.skipped);
      const ok = r.results.length - ko.length - skipped.length;
      $("#cor-res").innerHTML = r.results.length ? alertBox(ko.length || skipped.length ? "warn" : "ok", `<strong>${ok} / ${r.results.length} cas conformes</strong> (simulation dans le moteur, aucun envoi).${skipped.length ? ` ${skipped.length} cas non rejoué(s) faute de temps : relance le rejeu.` : ""}${ko.length ? `<ul class="small">${ko.map((x) => `<li>Cas n° ${x.id} : ${esc(x.detail)}</li>`).join("")}</ul>` : ""}`) : alertBox("info", "Aucun cas validé à rejouer.");
    } catch (err) { fail(err); }
  }));
}

// ---------- Laboratoire ----------
async function tabLab(body) {
  const { scenarios } = await api("quality_scenarios");
  const OPTS = [["suspended", "Contact suspendu (Pas payé)"], ["handoffOpen", "Reprise humaine en cours"], ["doNotContact", "Demande « ne plus contacter »"], ["commercialOptout", "Refus commercial enregistré"], ["offerPending", "Offre présentée récemment"], ["freeMediaEnabled", "Photos gratuites autorisées"], ["telegramTimeout", "Timeout Telegram simulé"], ["resumeAfterCrash", "Reprise après interruption"]];
  body.innerHTML = `${alertBox("info", "<strong>Simulation uniquement.</strong> Conversation fictive rejouée dans le vrai moteur de décision du worker. Aucun message Telegram, aucun média, aucun paiement, aucun appel NoTrack ; rien n'est enregistré dans les conversations. Le modèle est remplacé par les réponses que tu saisis (versions A et B).")}
    <div class="grid-2"><section class="panel"><div class="panel-head"><div><h2>Scénario</h2></div></div>
      <div class="field"><label for="lab-preset">Scénario difficile</label><select id="lab-preset"><option value="">Personnalisé</option>${scenarios.map((s) => `<option value="${esc(s.id)}">${esc(s.label)}</option>`).join("")}</select></div>
      <div class="field"><label for="lab-msgs">Messages (un par ligne : « C: » contact, « IA: » réponse précédente)</label><textarea id="lab-msgs" rows="6" maxlength="6000">C: salut, tu fais quoi ce soir ?</textarea></div>
      <div class="field"><label for="lab-a">Réponse candidate A</label><textarea id="lab-a" rows="2" maxlength="600">Je me pose tranquillement, et toi ?</textarea></div>
      <div class="field"><label for="lab-b">Réponse candidate B (facultative, pour comparer)</label><textarea id="lab-b" rows="2" maxlength="600"></textarea></div>
      <fieldset class="field"><legend>Situation</legend><div class="chips">${OPTS.map(([k, l]) => `<label class="small" style="display:inline-flex;gap:6px;align-items:center;margin-right:10px"><input type="checkbox" data-opt="${k}">${esc(l)}</label>`).join("")}</div></fieldset>
      <button type="button" class="btn-primary" id="lab-run">${icon("play")}Simuler</button></section>
      <section class="panel" id="lab-out">${emptyState("Aucune simulation", "Choisis un scénario ou écris une conversation fictive.", "", "robot")}</section></div>`;
  const toText = (msgs) => msgs.map((m) => `${m.role === "contact" ? "C" : m.role === "ai" ? "IA" : "Moi"}: ${m.text}`).join("\n");
  $("#lab-preset").addEventListener("change", (e) => {
    const s = scenarios.find((x) => x.id === e.target.value); if (!s) return;
    $("#lab-msgs").value = toText(s.input.messages); $("#lab-a").value = s.input.candidate; $("#lab-b").value = "";
    $$("[data-opt]").forEach((c) => { c.checked = !!s.input.options?.[c.dataset.opt]; });
  });
  $("#lab-run").addEventListener("click", (e) => busy(e.currentTarget, async () => {
    const messages = $("#lab-msgs").value.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
      const m = l.match(/^(c|contact|ia|ai|moi|owner)\s*:\s*(.*)$/i);
      return m ? { role: /^c/i.test(m[1]) ? "contact" : /^(ia|ai)$/i.test(m[1]) ? "ai" : "owner", text: m[2] } : { role: "contact", text: l };
    });
    const options = Object.fromEntries($$("[data-opt]").filter((c) => c.checked).map((c) => [c.dataset.opt, true]));
    const candidates = [$("#lab-a").value, $("#lab-b").value].filter((x) => x.trim());
    try { const r = await api("quality_simulate", { messages, candidates: candidates.length ? candidates : [""], options }); $("#lab-out").innerHTML = labResult(r); }
    catch (err) { fail(err); }
  }));
}
const OUTCOME = { sent: ["Envoyé (simulé)", "ok"], draft: ["Brouillon", ""], skipped: ["Pas de réponse", ""], nothing: ["Rien à envoyer", ""], requeue: ["Reporté", "warn"], failed: ["Échec", "err"], unconfirmed: ["Envoi incertain (pas de renvoi)", "warn"], cancelled: ["Annulé (IA suspendue)", "warn"] };
function labResult(r) {
  return `<div class="panel-head"><div><h2>Résultat</h2><p class="small">${r.cost_basis ? `Coût estimé à partir de la moyenne réelle de tes 7 derniers jours (${r.cost_basis.avg_tokens_in} tokens en entrée, ${r.cost_basis.avg_tokens_out} en sortie par appel).` : "Coût non estimable : aucune mesure de tokens récente."}</p></div></div>
    <div class="${r.results.length > 1 ? "grid-2" : ""}">${r.results.map((x, i) => `<div><h3>Version ${"AB"[i]}</h3><dl class="kv">
      <dt>Issue</dt><dd>${badge(...(OUTCOME[x.outcome] || [x.outcome, ""]))}${x.reason ? `<div class="small muted">${esc(x.reason)}</div>` : ""}</dd>
      <dt>Intention</dt><dd>${esc(x.intent)}</dd>
      <dt>Actions prévues</dt><dd>${x.planned_actions.length ? x.planned_actions.map((a) => badge(a)).join(" ") : "—"}</dd>
      <dt>Bloquées</dt><dd>${x.refused_actions.length ? x.refused_actions.map((a) => `${esc(a.action)} : ${esc(a.reason)}`).join("<br>") : "—"}</dd>
      <dt>Envoyé (simulé)</dt><dd>${x.sent.length ? x.sent.map((s) => `${s.kind === "text" ? "" : badge(s.kind === "photo" ? "Photo fictive" : "Vidéo fictive", "info") + " "}${esc(s.text || "")}`).join("<br>") : "rien"}</dd>
      <dt>Anomalies</dt><dd>${x.anomalies.length ? x.anomalies.map((a) => badge(a.description, SEV[a.severity][1])).join(" ") : badge("Aucune", "ok")}</dd>
      <dt>Appels modèle</dt><dd>${x.model_calls} · ${x.estimated_cost_usd === null ? "coût non estimable" : `≈ ${usd(x.estimated_cost_usd)}`}</dd></dl>
      <details><summary>Déroulé (${x.events.length})</summary><ol class="small">${x.events.map((ev) => `<li><strong>${esc(ev.step)}</strong> : ${esc(ev.detail)}</li>`).join("")}</ol></details>
      ${x.guidance.length ? `<details><summary>Consignes du moteur (${x.guidance.length})</summary><ul class="small">${x.guidance.map((g) => `<li>${esc(g)}</li>`).join("")}</ul></details>` : ""}</div>`).join("")}</div>`;
}

// ---------- Coûts et performance ----------
async function tabCosts(body) {
  const o = await loadOverview();
  const u = o.usage;
  body.innerHTML = `<div class="row" style="margin:8px 0 12px">${periodPicker()}</div>
    ${u.unpriced_calls ? alertBox("warn", `${nf.format(u.unpriced_calls)} appel(s) sans coût enregistré (tarif non configuré au moment de l'appel) : le coût total est sous-estimé d'autant.`) : ""}
    <div class="stats-grid">
      ${statCard({ label: "Appels NoTrack", value: nf.format(u.calls), sub: `aujourd'hui : ${nf.format(u.today_calls)}${u.daily_cap ? ` / ${nf.format(u.daily_cap)} (${pctTxt({ value: u.cap_used_pct })})` : " (aucun plafond)"}`, ic: "cpu" })}
      ${statCard({ label: "Coût total", value: usd(u.cost_usd), sub: "tarif configuré", ic: "card" })}
      ${statCard({ label: "Coût par réponse", value: usd(u.cost_per_call_usd), ic: "chat" })}
      ${statCard({ label: "Coût par conversation", value: usd(u.cost_per_conversation_usd), ic: "users" })}
      ${statCard({ label: "Tokens", value: `${nf.format(u.tokens_in)} / ${nf.format(u.tokens_out)}`, sub: "entrée / sortie", ic: "list" })}
      ${statCard({ label: "Erreurs fournisseur", value: nf.format(u.provider_errors), tone: u.provider_errors ? "warn" : "", ic: "alert" })}
      ${statCard({ label: "Réservations abandonnées", value: nf.format(u.abandoned_reservations), sub: `${nf.format(u.cap_refusals)} refus pour plafond`, ic: "clock" })}
      ${statCard({ label: "Temps de traitement médian", value: u.processing_ms_median === null ? "non mesurable" : `${(u.processing_ms_median / 1000).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} s`, sub: "prise en charge → confirmation Telegram", ic: "zap" })}
    </div>
    <p class="small muted">${esc(u.processing_note)} Le module Qualité IA n'ajoute aucun appel NoTrack : analyses par règles et laboratoire sans modèle.</p>
    <section class="panel"><div class="panel-head"><div><h2>Par jour</h2></div></div>${dataTable({ caption: "Consommation par jour", empty: "Aucun appel sur la période.", columns: [
      { label: "Jour", render: (r) => esc(fmtDate(r.day, false)) }, { label: "Appels", cls: "num", render: (r) => nf.format(r.calls) },
      { label: "Coût", cls: "num", render: (r) => esc(usd(r.usd)) }, { label: "Erreurs", cls: "num", render: (r) => nf.format(r.errors) },
    ], rows: [...u.by_day].reverse() })}</section>`;
  bindSegmented($("#qa-days"), (v) => { days = Number(v); window.relaisRender(); });
}
