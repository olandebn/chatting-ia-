// Intelligence artificielle : configuration, personnalité & mémoire, qualité des réponses, automatisations.
// Aucune clé API n'est lue ni affichée : seul l'état « présente / absente » renvoyé par le serveur est montré.
import { sb, state, q, api, fail, saveSettings, saveStarsSettingsMerged, previewSalesCall, MODES, DELAYS, setMode, isAdmin, lever, bindLever } from "../core.js";
import { $, $$, esc, icon, toast, nf, fmtDate, pageHeader, tabs, statCard, emptyState, loadingState, errorState, alertBox, badge, confirmDialog, dataTable, busy } from "../ui.js";

const TABS = [["modele", "Modèle et fournisseur"], ["comportement", "Comportement"], ["consommation", "Consommation"], ["fiabilite", "Fiabilité"]];
const providerLabel = (p) => (p === "notrack" ? "NoTrack" : p === "openai" ? "OpenAI" : "Claude (Anthropic)");

export async function viewAiConfig(main, tab) {
  const active = TABS.some(([k]) => k === tab) ? tab : "modele";
  window.relaisCrumb?.(active === "modele" ? "" : TABS.find(([k]) => k === active)[1]);
  main.innerHTML = `${pageHeader("Configuration IA", "Moteur, comportement, consommation et fiabilité de l'assistant.")}
    ${tabs(TABS, active, "#/app/ia", "Sections de la configuration IA")}<div id="tab-body">${loadingState()}</div>`;
  const body = $("#tab-body");
  try {
    if (active === "modele") await modelTab(body);
    else if (active === "comportement") behaviourTab(body);
    else if (active === "consommation") await consumptionTab(body);
    else await reliabilityTab(body);
  } catch (e) { body.innerHTML = errorState(e.message || String(e)); }
}

// ---------- Modèle et fournisseur ----------
async function modelTab(body) {
  const s = state.settings, admin = isAdmin();
  const since7 = new Date(Date.now() - 7 * 864e5).toISOString();
  const [st, errors] = await Promise.all([
    admin ? api("admin_status").catch((e) => ({ error: e.message })) : Promise.resolve(null),
    q(sb.from("replies").select("id,error,created_at,chat_id,chats(title)").eq("status", "failed").gte("created_at", since7).order("created_at", { ascending: false }).limit(10)).catch(() => []),
  ]);
  const engine = st && !st.error ? `${providerLabel(st.ai_provider)} · ${st.ai_provider === "notrack" ? "notrack-uncensored" : st.ai_provider === "openai" ? st.openai_model : st.model}` : null;
  body.innerHTML = `${s.ai_paused_reason ? alertBox("err", `<strong>IA suspendue</strong> : ${esc(s.ai_paused_reason)}. Les messages sont conservés ; aucune génération n'a lieu. <button type="button" class="btn-sm" id="resume-ai">Reprendre après correction</button>`) : ""}
    <div class="grid-2" style="margin-top:${s.ai_paused_reason ? 16 : 0}px">
      <section class="panel"><div class="panel-head"><div><h2>Moteur actif</h2><p>Fournisseur utilisé pour toutes les réponses Telegram. Réglage global.</p></div>
        ${badge(s.ai_paused_reason ? "Suspendu" : "Opérationnel", s.ai_paused_reason ? "err" : "ok", true)}</div>
        ${!admin ? `<p class="muted" style="margin:0">Le moteur est géré par l'administrateur de la plateforme.</p>`
          : st?.error ? alertBox("err", "Impossible de charger la configuration : " + esc(st.error))
          : `<dl class="kv"><dt>Moteur</dt><dd>${esc(engine)}</dd>
              <dt>Clé Claude</dt><dd>${badge(st.has_anthropic_key ? "Enregistrée" : "Manquante", st.has_anthropic_key ? "ok" : "err")}</dd>
              <dt>Clé OpenAI</dt><dd>${badge(st.has_openai_key ? "Présente" : "Absente", st.has_openai_key ? "ok" : "warn")}</dd>
              <dt>Clé NoTrack</dt><dd>${badge(st.has_notrack_key ? "Présente" : "Absente", st.has_notrack_key ? "ok" : "warn")}</dd></dl>
            <form id="engine-form" style="margin-top:16px">
              <div class="field"><label for="provider">Fournisseur IA</label><select id="provider">
                <option value="anthropic" ${!st.ai_provider || st.ai_provider === "anthropic" ? "selected" : ""}>Claude — Anthropic</option>
                <option value="openai" ${st.ai_provider === "openai" ? "selected" : ""}>OpenAI — GPT</option>
                <option value="notrack" ${st.ai_provider === "notrack" ? "selected" : ""}>NoTrack — API avec crédit d'essai</option></select></div>
              <details class="advanced"><summary>Avancé : modèles</summary><div class="adv-body">
                <div class="field"><label for="model">Modèle Claude</label><input id="model" value="${esc(st.model ?? "claude-haiku-5-5")}"></div>
                <div class="field"><label for="openai-model">Modèle OpenAI</label><select id="openai-model">
                  <option value="gpt-5.4-mini" ${st.openai_model !== "gpt-5.4" ? "selected" : ""}>GPT-5.4 mini — économique</option>
                  <option value="gpt-5.4" ${st.openai_model === "gpt-5.4" ? "selected" : ""}>GPT-5.4 — plus performant</option></select></div>
                <p class="hint">Les clés OpenAI et NoTrack s'enregistrent uniquement dans Supabase → Edge Functions → Secrets (OPENAI_API_KEY, NOTRACK_API_KEY), jamais dans le navigateur ni dans GitHub. La clé Claude se saisit dans <a href="#/app/connexions">Connexions & intégrations</a>.</p></div></details>
              <div class="form-actions start"><button type="submit" class="btn-primary">Enregistrer le moteur</button></div></form>`}
      </section>
      <section class="card card-flush"><div class="panel-head" style="padding:16px 20px 0"><div><h2>Erreurs récentes</h2><p>Réponses non envoyées ces 7 derniers jours.</p></div>${badge(String(errors.length), errors.length ? "err" : "ok")}</div>
        ${dataTable({ caption: "Erreurs récentes", rows: errors, empty: "Aucune réponse en échec cette semaine.", columns: [
          { label: "Date", render: (r) => `<span class="nowrap">${fmtDate(r.created_at)}</span>` },
          { label: "Contact", render: (r) => esc(r.chats?.title || "—") },
          { label: "Erreur", render: (r) => `<span class="clamp-2" style="color:var(--err)" title="${esc(r.error || "inconnue")}">${esc(r.error || "inconnue")}</span>` },
        ] })}<p class="hint" style="padding:0 20px 14px"><a href="#/app/journaux">Tous les journaux</a></p></section>
    </div>`;
  $("#resume-ai")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    try { await api("resume_ai", {}); toast("IA réactivée"); state.overview = null; window.relaisRender(); } catch (err) { fail(err); }
  }));
  $("#engine-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const patch = {};
    if ($("#provider").value !== (st.ai_provider || "anthropic")) patch.ai_provider = $("#provider").value;
    if ($("#model").value.trim() && $("#model").value.trim() !== st.model) patch.anthropic_model = $("#model").value.trim();
    if ($("#openai-model").value !== (st.openai_model || "gpt-5.4-mini")) patch.openai_model = $("#openai-model").value;
    if (!Object.keys(patch).length) return toast("Rien à enregistrer.");
    if (patch.ai_provider && !(await confirmDialog({ title: `Passer à ${providerLabel(patch.ai_provider)} ?`, message: "Le changement s'applique immédiatement à tous les utilisateurs de Relais IA.", confirmLabel: "Changer de moteur" }))) return;
    await busy(e.submitter, async () => { try { await api("admin_save", patch); toast("Configuration enregistrée"); modelTab(body); } catch (err) { fail(err); } });
  });
}

// ---------- Comportement ----------
function behaviourTab(body) {
  const s = state.settings;
  body.innerHTML = `<section class="panel"><div class="panel-head"><div><h2>Mode de réponse</h2><p>Appliqué aux discussions en cours et aux nouvelles discussions, sauf réglage particulier d'une discussion.</p></div></div>
      ${lever(s.mode)}<div class="mode-banner" id="mode-banner">${MODES[s.mode].banner}</div></section>
    <section class="panel"><div class="panel-head"><div><h2>Délai de réponse</h2><p>Pour chaque nouveau message, l'assistant choisit un instant au hasard dans la plage.</p></div></div>
      <div class="chips" id="delays" role="group" aria-label="Délai de réponse">${DELAYS.map(([a, b, l]) => `<button type="button" class="chip" aria-pressed="${s.delay_min_s === a && s.delay_max_s === b}" data-a="${a}" data-b="${b}">${l}</button>`).join("")}</div>
      <p class="hint">Les réponses déjà programmées gardent leur échéance. Les pauses et les droits Telegram restent prioritaires.</p></section>
    <div class="grid-2" style="margin-top:16px">
      <section class="panel"><div class="panel-head"><div><h2>Paramètres de réponse</h2><p>Longueur, emojis, ton et registre, par compte.</p></div></div>
        <form id="style-form" class="form-grid">
          <div class="field"><label for="v2-length">Longueur</label><select id="v2-length">
            <option value="short" ${s.reply_length === "short" ? "selected" : ""}>Courte (10–20 mots)</option>
            <option value="medium" ${!s.reply_length || s.reply_length === "medium" ? "selected" : ""}>Moyenne (20–35 mots)</option>
            <option value="long" ${s.reply_length === "long" ? "selected" : ""}>Longue (35–60 mots)</option></select></div>
          <div class="field"><label for="v2-emoji">Emojis</label><select id="v2-emoji">
            <option value="none" ${s.emoji_level === "none" ? "selected" : ""}>Aucun</option>
            <option value="rare" ${!s.emoji_level || s.emoji_level === "rare" ? "selected" : ""}>Rares (0–1)</option>
            <option value="frequent" ${s.emoji_level === "frequent" ? "selected" : ""}>Fréquents (0–2)</option></select></div>
          <div class="field"><label for="v2-tone">Ton</label><select id="v2-tone">
            <option value="warm" ${!s.reply_tone || s.reply_tone === "warm" ? "selected" : ""}>Chaleureux</option>
            <option value="neutral" ${s.reply_tone === "neutral" ? "selected" : ""}>Neutre</option>
            <option value="professional" ${s.reply_tone === "professional" ? "selected" : ""}>Professionnel</option></select></div>
          <div class="field"><label for="v2-pronouns">Registre</label><select id="v2-pronouns">
            <option value="tu" ${!s.pronouns || s.pronouns === "tu" ? "selected" : ""}>Tutoiement</option>
            <option value="vous" ${s.pronouns === "vous" ? "selected" : ""}>Vouvoiement</option></select></div>
          <div class="wide"><button type="submit" class="btn-primary">Enregistrer</button></div></form></section>
      <section class="panel"><div class="panel-head"><div><h2>Mention de l'IA</h2><p>Ajoutée une seule fois, au premier message de l'assistant dans chaque discussion.</p></div></div>
        <label class="switch"><input type="checkbox" id="notice-on" ${s.ai_notice_enabled ? "checked" : ""}><span class="track"></span>Prévenir mes contacts</label>
        <div class="field" style="margin-top:12px"><label for="notice">Texte de la mention</label><textarea id="notice" maxlength="300" rows="3">${esc(s.ai_notice_text)}</textarea></div>
        <button type="button" class="btn-sm" id="notice-save">Enregistrer la mention</button></section>
    </div>
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Instructions et personnalité</h2><p>Présentation, consignes et exemples se règlent dans les pages dédiées.</p></div></div>
      <div class="row"><a class="btn btn-sm" href="#/app/personnalite">${icon("brain")}Personnalité & mémoire</a><a class="btn btn-sm" href="#/app/qualite">${icon("sparkle")}Qualité des réponses</a></div></section>
    <details class="advanced" style="margin-top:16px"><summary>Avancé : reprise et anti-rebond</summary><div class="adv-body"><div class="form-grid">
      <form id="resume-form"><div class="field"><label for="resume">Reprise après mes réponses (minutes)</label>
        <input id="resume" type="number" min="0" max="1440" value="${esc(String(s.resume_minutes ?? 30))}">
        <p class="hint">Quand tu réponds toi-même, l'assistant attend avant de reprendre cette discussion. Par défaut : 30 min.</p></div>
        <button class="btn-sm" type="submit">Enregistrer</button></form>
      <form id="debounce-form"><div class="field"><label for="debounce">Anti-rebond (secondes)</label>
        <input id="debounce" type="number" min="1" max="30" value="${esc(String(s.debounce_seconds ?? 4))}">
        <p class="hint">Attente après le dernier message d'un contact avant de répondre, pour regrouper les messages envoyés à la suite.</p></div>
        <button class="btn-sm" type="submit">Enregistrer</button></form></div></div></details>`;
  bindLever($("#lever"), async (m) => {
    setMode(m); $("#mode-banner").textContent = MODES[m].banner;
    try { await saveSettings({ mode: m }, `Mode ${MODES[m].label} activé`); const pill = document.querySelector(".mode-pill"); if (pill) pill.lastChild.textContent = "Mode " + MODES[m].label; }
    catch (e) { fail(e); }
  });
  $$("#delays .chip").forEach((c) => c.addEventListener("click", async () => {
    $$("#delays .chip").forEach((x) => x.setAttribute("aria-pressed", String(x === c)));
    try { await saveSettings({ delay_min_s: Number(c.dataset.a), delay_max_s: Number(c.dataset.b) }, `Délai ${c.textContent} enregistré`); } catch (e) { fail(e); }
  }));
  $("#style-form").addEventListener("submit", (e) => { e.preventDefault(); busy(e.submitter, () => saveSettings({ reply_length: $("#v2-length").value, emoji_level: $("#v2-emoji").value, reply_tone: $("#v2-tone").value, pronouns: $("#v2-pronouns").value }, "Paramètres de réponse enregistrés").catch(fail)); });
  $("#notice-on").addEventListener("change", (e) => saveSettings({ ai_notice_enabled: e.target.checked }, e.target.checked ? "Mention activée" : "Mention désactivée").catch(fail));
  $("#notice-save").addEventListener("click", (e) => busy(e.currentTarget, () => saveSettings({ ai_notice_text: $("#notice").value.trim() }, "Mention enregistrée").catch(fail)));
  $("#resume-form").addEventListener("submit", (e) => {
    e.preventDefault(); const v = Math.max(0, Math.min(1440, Number($("#resume").value) || 0));
    busy(e.submitter, () => saveSettings({ resume_minutes: v }, `Pause de ${v} min enregistrée`).catch(fail));
  });
  $("#debounce-form").addEventListener("submit", (e) => {
    e.preventDefault(); const v = Math.min(30, Math.max(1, Number($("#debounce").value) || 4));
    busy(e.submitter, () => saveSettings({ debounce_seconds: v }, `Anti-rebond de ${v} s enregistré`).catch(fail));
  });
}

// ---------- Consommation ----------
async function consumptionTab(body) {
  const from = new Date(Date.now() - 30 * 864e5).toISOString(), to = new Date().toISOString();
  const [d, v2, saved] = await Promise.all([
    q(sb.rpc("commercial_dashboard", { p_days: 30 })).catch(() => null),
    q(sb.rpc("get_relais_v2_stats", { p_from: from, p_to: to })).catch(() => null),
    q(sb.from("bot_settings").select("ai_daily_max_calls,ai_daily_budget_usd,ai_price_per_mtok").maybeSingle()),
  ]);
  Object.assign(state.settings, saved || {});
  const s = state.settings, admin = isAdmin();
  const usd = (v) => (v === null || v === undefined ? "tarif non configuré" : `$${Number(v).toFixed(4)}`);
  body.innerHTML = `${d ? `<div class="stats-grid">
      ${statCard({ label: "Appels IA (30 j)", value: nf.format(d.ai_calls), sub: d.ai_unpriced_calls ? `${nf.format(d.ai_unpriced_calls)} sans tarif` : "", ic: "cpu" })}
      ${statCard({ label: "Tokens entrée / sortie", value: `${nf.format(d.tokens_in)} / ${nf.format(d.tokens_out)}` })}
      ${statCard({ label: "Coût total (30 j)", value: usd(d.ai_cost_usd) })}
      ${statCard({ label: "Coût par conversation", value: usd(d.cost_per_conversation_usd) })}
      ${statCard({ label: "Coût par achat", value: d.stars_purchases ? usd(d.cost_per_purchase_usd) : "aucun achat" })}
      ${statCard({ label: "Appels IA économisés", value: nf.format(d.ai_calls_avoided), sub: "estimation : réponses sans modèle" })}
    </div>` : alertBox("info", "Le suivi de consommation n'est pas disponible sur cette base.")}
    ${v2 ? `<p class="hint">Estimation sur 30 jours (statistiques V2) : $${Number(v2.estimated_ai_cost_usd || 0).toFixed(4)} · entrée ${nf.format(Number(v2.tokens_in || 0))} tokens · sortie ${nf.format(Number(v2.tokens_out || 0))} tokens. « Appels IA économisés » compte les réponses produites sans modèle (refus, offres, accusés ignorés, IA en pause).</p>` : ""}
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Plafonds quotidiens</h2><p>Au-delà d'un plafond, aucune génération IA : les messages sont conservés et tu es prévenu.</p></div>${admin ? "" : badge("Administrateur", "")}</div>
      ${admin ? "" : alertBox("info", "Seul un administrateur peut modifier ces plafonds.")}
      <form id="limits"><fieldset style="border:0;padding:0;margin:0" ${admin ? "" : "disabled"}><div class="form-grid">
        <div class="field"><label for="st-maxcalls">Appels IA maximum par jour</label><input id="st-maxcalls" type="number" min="0" placeholder="illimité" value="${esc(String(s.ai_daily_max_calls ?? ""))}"></div>
        <div class="field"><label for="st-maxusd">Budget IA par jour (USD)</label><input id="st-maxusd" type="number" min="0" step="0.01" placeholder="illimité" value="${esc(String(s.ai_daily_budget_usd ?? ""))}"></div></div>
        <details class="advanced" style="margin-top:4px"><summary>Avancé : tarif des tokens</summary><div class="adv-body">
          <div class="field"><label for="st-price">Tarif IA (USD par million de tokens, entrée/sortie)</label><input id="st-price" placeholder="ex. 0.8/4" value="${esc(s.ai_price_per_mtok || "")}">
          <p class="hint">Sans tarif, les tokens sont mesurés mais aucun coût n'est inventé.</p></div></div></details>
        <div class="form-actions start"><button class="btn-primary" type="submit">Enregistrer les plafonds</button></div></fieldset></form></section>`;
  $("#limits").addEventListener("submit", async (e) => {
    e.preventDefault();
    const num = (v) => (v === "" ? null : Number(v));
    const price = $("#st-price").value.trim();
    if (price && !/^\s*\d+(\.\d+)?\s*\/\s*\d+(\.\d+)?\s*$/.test(price)) return toast("Tarif attendu sous la forme entrée/sortie, ex. 0.8/4", true);
    await busy(e.submitter, async () => {
      try { await saveStarsSettingsMerged({ ai_daily_max_calls: num($("#st-maxcalls").value), ai_daily_budget_usd: num($("#st-maxusd").value), ai_price_per_mtok: price || null }); toast("Plafonds IA enregistrés"); consumptionTab(body); }
      catch (err) { fail(err); }
    });
  });
  const extra = document.createElement("div");
  body.append(extra);
  await profitSection(extra);
}

// ---------- Fiabilité ----------
async function reliabilityTab(body) {
  const since = new Date(Date.now() - 7 * 864e5);
  const [acts, failedReplies, funnel] = await Promise.all([
    q(sb.from("conversation_actions").select("action,status,error,created_at,chat_id,chats(title)").in("status", ["refused", "failed", "unconfirmed"]).gte("created_at", since.toISOString()).order("created_at", { ascending: false }).limit(300))
      .catch(() => q(sb.from("conversation_actions").select("action,status,error,created_at,chat_id").in("status", ["refused", "failed", "unconfirmed"]).gte("created_at", since.toISOString()).order("created_at", { ascending: false }).limit(300))),
    q(sb.from("replies").select("id", { count: "exact", head: false }).eq("status", "failed").gte("created_at", since.toISOString()).limit(500)).catch(() => []),
    q(sb.rpc("get_conversion_funnel", { p_from: since.toISOString(), p_to: new Date().toISOString() })).catch(() => null),
  ]);
  const blocked = acts.filter((a) => a.action === "SEND_TEXT" && a.status === "refused");
  const refused = acts.filter((a) => a.status === "refused" && a.action !== "SEND_TEXT");
  const media = acts.filter((a) => /^SEND_(FREE|PAID)/.test(a.action) && ["failed", "unconfirmed"].includes(a.status));
  const KIND = (a) => a.action === "SEND_TEXT" && a.status === "refused" ? "Affirmation bloquée" : a.status === "refused" ? "Action refusée" : /^SEND_(FREE|PAID)/.test(a.action) ? "Échec média" : "Échec";
  body.innerHTML = `<div class="stats-grid">
      ${statCard({ label: "Affirmations bloquées", value: nf.format(blocked.length), sub: "contradictions détectées (photo, appel…)", tone: blocked.length ? "warn" : "", ic: "shield" })}
      ${statCard({ label: "Actions refusées", value: nf.format(refused.length), sub: "par les règles du serveur", ic: "hand" })}
      ${statCard({ label: "Échecs d'envoi média", value: nf.format(media.length), sub: "non comptés dans les quotas", tone: media.length ? "err" : "", ic: "image" })}
      ${statCard({ label: "Réponses en échec", value: nf.format(failedReplies.length), tone: failedReplies.length ? "err" : "", href: "#/app/ia/modele", ic: "alert" })}
      ${funnel ? statCard({ label: "Réponses corrigées", value: nf.format(Number(funnel.quality_fixes || 0)), sub: "contrôle qualité avant envoi", ic: "sparkle" }) : ""}
    </div>
    <section class="card card-flush" style="margin-top:16px"><div class="panel-head" style="padding:16px 20px 0"><div><h2>Événements des 7 derniers jours</h2><p>Lecture seule. Le contrôle de vérité bloque toute annonce d'envoi, d'appel ou de paiement non confirmée.</p></div><a class="btn btn-sm" href="#/app/journaux">Journaux complets</a></div>
      ${dataTable({ caption: "Événements de fiabilité", rows: acts.slice(0, 50), empty: "Aucun refus ni échec cette semaine.", rowAttrs: (a) => `data-chat-row="${a.chat_id}"`, columns: [
        { label: "Date", render: (a) => `<span class="nowrap">${fmtDate(a.created_at)}</span>` },
        { label: "Type", render: (a) => badge(KIND(a), a.status === "refused" ? "warn" : "err") },
        { label: "Contact", render: (a) => `<a href="#/app/conversations" data-chat="${a.chat_id}">${esc(a.chats?.title || "Ouvrir")}</a>` },
        { label: "Action", render: (a) => `<span class="mono">${esc(a.action)}</span>` },
        { label: "Détail", render: (a) => esc(a.error || "—") },
      ] })}</section>`;
  $$("[data-chat]", body).forEach((a) => a.addEventListener("click", () => { state.selectedChat = Number(a.dataset.chat); }));
}

// ---------- Personnalité & mémoire ----------
function lockedNote(feature) {
  return `<div class="locked-note"><div><strong>${esc(feature)} est réservé aux abonnements Pro et Scale.</strong>
    <p class="small muted" style="margin:4px 0 0">Ton abonnement actuel : ${esc(state.overview.plan?.name ?? "")}.</p></div><a class="btn btn-sm" href="#/app/parametres">Voir les abonnements</a></div>`;
}
export async function viewPersona(main) {
  const s = state.settings, ok = !!state.overview.plan?.learning, bot = state.overview.bot_username;
  const instr = await q(sb.from("instructions").select("*").order("created_at", { ascending: false }));
  main.innerHTML = `${pageHeader("Personnalité & mémoire", "Qui est l'assistant, les règles qu'il suit et ce qu'il retient de chaque contact.", `<a class="btn btn-sm" href="#/guide">${icon("book")}Guide d'apprentissage</a>`)}
    ${ok ? "" : lockedNote("L'apprentissage")}
    <section class="panel"><div class="panel-head"><div><h2>Présentation</h2><p>Ce que l'assistant doit savoir sur toi pour répondre juste.</p></div></div>
      <label class="sr-only" for="persona">Présentation</label>
      <textarea id="persona" rows="5" maxlength="3000" placeholder="Ex. : Je m'appelle Léa, je suis coach sportive à Lyon. Je propose des programmes en ligne. Je réponds de façon chaleureuse et directe.">${esc(s.persona)}</textarea>
      <p class="hint">N'écris pas ici d'informations privées sur tes contacts : chaque discussion a sa propre mémoire.</p>
      <div class="form-actions start"><button type="button" class="btn-primary" id="persona-save">Enregistrer la présentation</button></div></section>
    <div class="grid-2" style="margin-top:16px">
      <section class="panel"><div class="panel-head"><div><h2>Nouvelle consigne</h2><p>Une règle courte et vérifiable. Les consignes passent avant le style observé.</p></div></div>
        <form id="instr-form"><label class="sr-only" for="instr">Consigne</label><textarea id="instr" maxlength="1000" rows="3" ${ok ? "" : "disabled"} placeholder="Ex. : Je tutoie mes contacts, je réponds en 1 à 3 phrases et j'utilise parfois « dsl » ou « mdr » quand le ton s'y prête."></textarea>
          <div class="form-actions start"><button class="btn-primary" type="submit" ${ok ? "" : "disabled"}>Enregistrer la consigne</button></div></form>
        <p class="hint">Depuis Telegram : envoie <b>/learn ta consigne</b> en privé à ${bot ? "@" + esc(bot) : "ton bot"}.</p></section>
      <section class="panel"><div class="panel-head"><div><h2>Mémoire des contacts</h2><p>Comment l'assistant se souvient.</p></div>${badge("Isolée par contact", "ok", true)}</div>
        <ul class="list small"><li>Chaque discussion a sa propre mémoire, jamais partagée avec un autre contact.</li>
          <li>Messages conservés 30 jours maximum.</li><li>Un contact peut écrire /stopai pour arrêter l'IA et effacer sa mémoire.</li>
          <li>Le résumé d'un contact se consulte et s'efface depuis sa fiche dans <a href="#/app/conversations">Conversations</a>.</li></ul></section>
    </div>
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Consignes</h2><p>Désactive une consigne pour la mettre de côté sans la supprimer.</p></div>${badge(String(instr.length))}</div>
      ${instr.length ? `<ul class="list">${instr.map((i) => `<li data-id="${i.id}"><div class="grow"><div>${esc(i.text)}</div>
          <div class="small muted">${i.source === "telegram" ? "Ajoutée via /learn" : "Ajoutée depuis le tableau de bord"} · ${fmtDate(i.created_at)}</div></div>
          <div class="row" style="flex-wrap:nowrap"><label class="switch"><input type="checkbox" data-act="toggle" ${i.active ? "checked" : ""}><span class="track"></span><span class="sr-only">Consigne active</span></label>
          <button type="button" class="btn-ghost btn-icon btn-danger" data-act="del" aria-label="Supprimer la consigne">${icon("trash")}</button></div></li>`).join("")}</ul>`
        : emptyState("Aucune consigne", "Commence par ton registre : tutoiement, longueur des réponses, expressions.")}</section>`;
  $("#persona-save").addEventListener("click", (e) => busy(e.currentTarget, () => saveSettings({ persona: $("#persona").value.trim() }, "Présentation enregistrée").catch(fail)));
  $("#instr-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("#instr").value.trim();
    if (text.length < 3) return toast("Écris une consigne d'au moins 3 caractères.", true);
    try { await q(sb.from("instructions").insert({ text })); toast("Consigne enregistrée"); window.relaisRender(); } catch (err) { fail(err); }
  });
  $$("li[data-id]").forEach((li) => {
    const id = Number(li.dataset.id);
    $("[data-act=toggle]", li).addEventListener("change", (e) => q(sb.from("instructions").update({ active: e.target.checked }).eq("id", id)).then(() => toast(e.target.checked ? "Consigne activée" : "Consigne désactivée")).catch(fail));
    $("[data-act=del]", li).addEventListener("click", async () => {
      if (!(await confirmDialog({ title: "Supprimer cette consigne ?", message: "Tu peux aussi simplement la désactiver.", confirmLabel: "Supprimer", danger: true }))) return;
      try { await q(sb.from("instructions").delete().eq("id", id)); li.remove(); toast("Consigne supprimée"); } catch (err) { fail(err); }
    });
  });
}

// ---------- Qualité des réponses ----------
function exampleItem(e, pending) {
  return `<li data-id="${e.id}"><div class="example grow"><div class="q">${esc(e.contact_text)}</div>
    ${pending ? `<label class="sr-only" for="ex-${e.id}">Ta réponse</label><textarea id="ex-${e.id}" rows="2">${esc(e.reply_text)}</textarea>` : `<div class="a">${esc(e.reply_text)}</div>`}</div>
    <div class="row" style="flex-wrap:nowrap">${pending ? `<button type="button" class="btn-primary btn-sm" data-act="validate">${icon("check")}Valider</button>` : ""}<button type="button" class="btn-ghost btn-icon btn-danger" data-act="del" aria-label="Supprimer l'exemple">${icon("trash")}</button></div></li>`;
}
export async function viewQuality(main) {
  const ok = !!state.overview.plan?.learning;
  const [pending, validated] = await Promise.all([
    q(sb.from("examples").select("*").eq("status", "pending").order("created_at", { ascending: false }).limit(50)),
    q(sb.from("examples").select("*").eq("status", "validated").order("created_at", { ascending: false }).limit(100)),
  ]);
  main.innerHTML = `${pageHeader("Qualité des réponses", "Tes vraies réponses, validées comme exemples, apprennent ton style à l'assistant.")}
    ${ok ? "" : lockedNote("L'apprentissage")}
    <div class="stats-grid">
      ${statCard({ label: "Exemples validés", value: nf.format(validated.length), sub: validated.length < 5 ? "5 minimum recommandés pour un style fiable" : "style observé fiable", tone: validated.length < 5 ? "warn" : "ok", ic: "checkCircle" })}
      ${statCard({ label: "Exemples à valider", value: nf.format(pending.length), tone: pending.length ? "warn" : "", ic: "edit" })}
      ${statCard({ label: "Fiabilité des réponses", value: "Voir", sub: "affirmations bloquées, échecs", href: "#/app/ia/fiabilite", ic: "shield" })}
    </div>
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Exemples à valider</h2><p>Tes réponses manuelles récentes. Valide celles qui te ressemblent, supprime celles qui contiennent une erreur, un secret ou une info personnelle. Les messages de l'assistant ne deviennent jamais des exemples.</p></div>${badge(String(pending.length), pending.length ? "warn" : "")}</div>
      ${pending.length ? `<ul class="list">${pending.map((e) => exampleItem(e, true)).join("")}</ul>` : emptyState("Rien à valider", "Réponds toi-même à quelques discussions Telegram : tes réponses apparaîtront ici.", "", "checkCircle")}</section>
    ${validated.length ? `<section class="panel"><details><summary><strong>Exemples validés (${validated.length})</strong></summary>
      <ul class="list" style="margin-top:12px">${validated.map((e) => exampleItem(e, false)).join("")}</ul></details></section>` : ""}`;
  $$("li[data-id]").forEach((li) => {
    const id = Number(li.dataset.id);
    $("[data-act=del]", li).addEventListener("click", async () => {
      if (!(await confirmDialog({ title: "Supprimer cet exemple ?", message: "Il ne servira plus à apprendre ton style.", confirmLabel: "Supprimer", danger: true }))) return;
      try { await q(sb.from("examples").delete().eq("id", id)); li.remove(); toast("Exemple supprimé"); state.overview = null; } catch (e) { fail(e); }
    });
    $("[data-act=validate]", li)?.addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
      try { await q(sb.from("examples").update({ status: "validated", reply_text: $("textarea", li).value.trim() }).eq("id", id)); toast("Exemple validé"); state.overview = null; window.relaisRender(); } catch (e) { fail(e); }
    }));
  });
}

// ---------- Automatisations ----------
export async function viewAutomations(main) {
  main.innerHTML = `${pageHeader("Automatisations", "Ce que l'assistant fait seul : parcours photo puis offre, paliers après achat confirmé.")}${loadingState()}`;
  let config;
  try { config = await previewSalesCall("status"); }
  catch (e) { main.innerHTML = `${pageHeader("Automatisations")}${errorState("Module indisponible. Vérifie le déploiement de la fonction preview-sales : " + e.message)}`; return; }
  const s = state.settings, settings = config.settings ?? {}, links = config.links ?? [], ladder = config.ladder ?? {};
  const linkOpts = (sel) => links.map((l) => `<option value="${l.id}" ${String(l.id) === String(sel) ? "selected" : ""}>${esc(l.title)}${l.price_label ? " — " + esc(l.price_label) : ""}${l.adult_only ? " (18+)" : ""}</option>`).join("");
  main.innerHTML = `${pageHeader("Automatisations", "Ce que l'assistant fait seul : parcours photo puis offre, paliers après achat confirmé.")}
    <div class="stats-grid">
      ${statCard({ label: "Mode de réponse", value: MODES[s.mode].label, sub: s.mode === "auto" ? "les automatisations peuvent agir" : "aucun envoi automatique", href: "#/app/ia/comportement", ic: "robot", tone: s.mode === "auto" ? "ok" : "" })}
      ${statCard({ label: "Parcours photo → offre", value: settings.auto_enabled ? "Activé" : "Désactivé", tone: settings.auto_enabled ? "ok" : "", ic: "image" })}
      ${statCard({ label: "Paliers PPV", value: ladder.enabled ? "Activés" : "Inactifs", tone: ladder.enabled ? "ok" : "", ic: "zap" })}
      ${statCard({ label: "Offres en Stars", value: s.stars_enabled ? "Activées" : "Désactivées", href: "#/app/offres/configuration", ic: "star", tone: s.stars_enabled ? "ok" : "" })}
    </div>
    <div class="grid-2" style="margin-top:16px">
      <section class="panel"><div class="panel-head"><div><h2>Parcours photo puis offre</h2><p>Envois de la page et parcours automatique.</p></div>${badge(settings.enabled ? "Envois autorisés" : "Envois coupés", settings.enabled ? "ok" : "warn", true)}</div>
        <form id="preview-config">
          <label class="switch" style="margin-bottom:12px"><input type="checkbox" id="pc-enabled" ${settings.enabled ? "checked" : ""}><span class="track"></span>Autoriser les envois d'aperçu et de lien</label>
          <label class="switch" style="margin-bottom:6px"><input type="checkbox" id="pc-auto" ${settings.auto_enabled ? "checked" : ""}><span class="track"></span>Parcours automatique (photo puis lien)</label>
          <p class="hint" style="margin-bottom:14px">En mode Automatique uniquement. Quand un contact demande une photo, l'IA envoie une photo gratuite de la <a href="#/app/medias">Bibliothèque média</a> (jamais deux fois la même). Après les médias gratuits, une nouvelle demande peut recevoir l'offre exacte (prix et lien). Aucune relance après refus. Pour les offres adultes, Dropp.fans effectue séparément les contrôles d'accès et d'âge.</p>
          <div class="field"><label for="pc-caption">Légende de la photo gratuite</label><textarea id="pc-caption" maxlength="300" rows="2" required>${esc(settings.preview_caption || "Voici un aperçu gratuit, comme demandé.")}</textarea></div>
          <div class="field"><label for="pc-intro">Message précédant le lien</label><textarea id="pc-intro" maxlength="300" rows="2" required>${esc(settings.offer_intro || "Voici les détails de cette offre :")}</textarea></div>
          <div class="field"><label for="pc-link">Lien de vente proposé</label><select id="pc-link"><option value="">Aucun</option>${linkOpts(settings.active_link_id)}</select>
            <p class="hint">Les liens se gèrent dans <a href="#/app/offres/offres">Offres & paiements</a>.</p></div>
          <div class="form-actions start"><button class="btn-primary" type="submit">Enregistrer</button></div></form></section>
      <section class="panel"><div class="panel-head"><div><h2>Paliers PPV — 5 € / 10 € / 20 € / 50 €</h2><p>Offres successives après chaque paiement réellement confirmé.</p></div>${badge(ladder.enabled ? "Configuré" : "Inactif", ladder.enabled ? "ok" : "warn", true)}</div>
        <p class="hint" style="margin-top:0">Le palier à 5 € est le lien choisi dans le parcours. Les rôles CRM adaptent la formulation, sans sauter de paiement obligatoire.</p>
        <form id="ppv-ladder-config">
          ${[[10, "link_10_id"], [20, "link_20_id"], [50, "link_50_id"]].map(([price, key]) => `<div class="field"><label for="ladder-${price}">Offre suivante à ${price} €</label>
            <select id="ladder-${price}"><option value="">Non configurée</option>${linkOpts(ladder[key])}</select></div>`).join("")}
          <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="ladder-enabled" ${ladder.enabled ? "checked" : ""}><span class="track"></span>Activer les offres progressives</label>
          ${alertBox("warn", "Aucun connecteur de confirmation automatique des paiements Dropp.fans n'est connecté. Sans paiement fiable enregistré pour le bon contact et le bon lien, le palier supérieur n'est jamais envoyé. Un clic ou un message du contact n'est pas une preuve d'achat.")}
          <div class="form-actions start"><button class="btn-primary" type="submit">Enregistrer les paliers</button></div></form></section>
    </div>`;
  $("#preview-config").addEventListener("submit", async (e) => {
    e.preventDefault();
    if ($("#pc-auto").checked && !settings.auto_enabled && !(await confirmDialog({ title: "Activer le parcours automatique ?", message: "En mode Automatique, l'IA pourra envoyer seule une photo gratuite puis l'offre aux contacts qui en font la demande.", confirmLabel: "Activer" }))) return;
    await busy(e.submitter, async () => {
      try {
        await previewSalesCall("configure", { enabled: $("#pc-enabled").checked, auto_enabled: $("#pc-auto").checked, preview_caption: $("#pc-caption").value.trim(), offer_intro: $("#pc-intro").value.trim(), active_link_id: $("#pc-link").value ? Number($("#pc-link").value) : null });
        toast("Réglages enregistrés"); viewAutomations(main);
      } catch (err) { fail(err); }
    });
  });
  $("#ppv-ladder-config").addEventListener("submit", async (e) => {
    e.preventDefault();
    const selected = (p) => ($("#ladder-" + p).value ? Number($("#ladder-" + p).value) : null);
    await busy(e.submitter, async () => {
      try { await previewSalesCall("configure_ladder", { enabled: $("#ladder-enabled").checked, link_10_id: selected(10), link_20_id: selected(20), link_50_id: selected(50) }); toast("Paliers enregistrés"); viewAutomations(main); }
      catch (err) { fail(err); }
    });
  });
}

// ---------- Rentabilité : budget IA par contact, première évocation des offres, statistiques ----------
// Aucun chiffre inventé : seules les ventes confirmées sont des ventes ; Stars et autres devises ne sont jamais convertis.
// ---------- Parcours commercial : tous les contacts, pagination et filtres côté serveur ----------
const FUNNEL_LEVEL = { 1: ["1 · ordinaire", ""], 2: ["2 · intéressé", "info"], 3: ["3 · achat engagé", "ok"], client: ["Client", "ok"] };
const usd4 = (v) => (v === null || v === undefined ? "sans tarif" : `$${Number(v).toFixed(4)}`);
function funnelTable(box, query = { page: 1, page_size: 25, sort: "calls" }) {
  if (!box) return;
  const qy = { ...query };
  const opt = (v, l, cur) => `<option value="${esc(String(v))}" ${String(cur ?? "") === String(v) ? "selected" : ""}>${esc(l)}</option>`;
  const render = (r) => {
    const c = r.counts;
    box.innerHTML = `
      <p class="hint">Niveau 1 : contact ordinaire · 2 : intérêt réel · 3 : achat engagé (demande d'achat explicite, clic sur une offre ou paiement commencé, sans refus depuis) · Client : sans limite.
        <b>Historique</b> : tous les appels IA du contact. <b>Depuis réactivation</b> : appels comptés pour le budget actuel (tout l'historique si le contact n'a jamais été réactivé). Rien n'est remis à zéro.</p>
      <form id="funnel-filters" class="form-grid" style="align-items:end">
        <div class="field"><label for="fn-search">Rechercher</label><input id="fn-search" type="search" maxlength="80" placeholder="Nom ou identifiant" value="${esc(qy.search ?? "")}"></div>
        <div class="field"><label for="fn-level">Niveau</label><select id="fn-level">${opt("", `Tous (${nf.format(c.all)})`, qy.level)}${opt(1, `1 · ordinaire (${nf.format(c.level[1])})`, qy.level)}${opt(2, `2 · intéressé (${nf.format(c.level[2])})`, qy.level)}${opt(3, `3 · achat engagé (${nf.format(c.level[3])})`, qy.level)}${opt("client", `Client (${nf.format(c.level.client)})`, qy.level)}</select></div>
        <div class="field"><label for="fn-preview">Preview</label><select id="fn-preview">${opt("", "Toutes", qy.preview)}${opt("true", `Envoyée (${nf.format(c.preview)})`, qy.preview)}${opt("false", "Non envoyée", qy.preview)}</select></div>
        <div class="field"><label for="fn-offered">Offre</label><select id="fn-offered">${opt("", "Toutes", qy.offered)}${opt("true", `Présentée (${nf.format(c.offered)})`, qy.offered)}${opt("false", "Non présentée", qy.offered)}</select></div>
        <div class="field"><label for="fn-engaged">Achat engagé</label><select id="fn-engaged">${opt("", "Tous", qy.engaged)}${opt("true", `Oui (${nf.format(c.engaged)})`, qy.engaged)}${opt("false", "Non", qy.engaged)}</select></div>
        <div class="field"><label for="fn-susp">Suspension</label><select id="fn-susp">${opt("", "Toutes", qy.suspended)}${opt("none", "IA active", qy.suspended)}${opt("any", `Suspendus (${nf.format(c.suspended)})`, qy.suspended)}${opt("budget", "À examiner", qy.suspended)}${opt("refusal", "Pas payé / refus", qy.suspended)}${opt("owner", "Suspendus à la main", qy.suspended)}</select></div>
        <div class="field"><label for="fn-sort">Trier par</label><select id="fn-sort">${opt("calls", "Appels historiques", qy.sort)}${opt("remaining", "Appels restants", qy.sort)}${opt("recent", "Dernier appel IA", qy.sort)}${opt("name", "Nom", qy.sort)}</select></div>
        <div class="form-actions start"><button class="btn-primary" type="submit">Filtrer</button></div>
      </form>
      ${c.over_limit ? `<p class="hint">${nf.format(c.over_limit)} contact(s) dépassent leur plafond actuel avec des appels faits avant l'activation des plafonds : ils passeront « À examiner » à leur prochain message, sans appel IA.</p>` : ""}
      ${dataTable({ caption: "Parcours commercial par contact", empty: "Aucun contact ne correspond à ces filtres.", rows: r.rows, columns: [
        { label: "Contact", render: (x) => esc(x.title || "Sans nom") },
        { label: "Niveau", render: (x) => badge(...(FUNNEL_LEVEL[x.level] || [String(x.level), ""])) },
        { label: "Historique", cls: "num", render: (x) => `${nf.format(x.calls_all)}<br><span class="hint">${usd4(x.usd_all)}</span>` },
        { label: "Depuis réactivation", cls: "num", render: (x) => `${nf.format(x.calls_reset)}<br><span class="hint">${usd4(x.usd_reset)}${x.reactivated_at ? ` · depuis le ${esc(fmtDate(x.reactivated_at))}` : " · jamais réactivé"}</span>` },
        { label: "Plafond", cls: "num", render: (x) => x.budget_limit === null ? (x.buyer ? "illimité" : "—") : nf.format(x.budget_limit) },
        { label: "Restants", cls: "num", render: (x) => x.budget_limit === null ? "—" : `${nf.format(x.budget_remaining)}${x.over_limit ? `<br><span class="hint">dépassé de ${nf.format(x.over_limit)}</span>` : ""}` },
        { label: "Preview", render: (x) => x.preview_sent ? "Envoyée" : "Non" },
        { label: "Offre", render: (x) => x.offered ? "Présentée" : "Non" },
        { label: "Commande", render: (x) => x.buyer ? "Payée" : x.order_started ? (x.engaged ? "Commencée" : "Commencée puis refusée") : "Non" },
        { label: "Achat confirmé", render: (x) => x.buyer ? badge("Oui", "ok") : "Non" },
        { label: "Suspension", render: (x) => x.suspended ? `${x.suspended === "budget" ? "À examiner" : x.suspended === "owner" ? "Suspendu à la main" : "Pas payé / refus"}${x.suspension_reason ? "<br><span class=\"hint\">" + esc(String(x.suspension_reason).slice(0, 140)) + "</span>" : ""}` : "—" },
      ] })}
      <div class="form-actions start" style="gap:8px;align-items:center">
        <button class="btn-ghost" type="button" id="fn-prev" ${r.page <= 1 ? "disabled" : ""}>Précédent</button>
        <span>Page ${nf.format(r.page)} / ${nf.format(r.pages)} · ${nf.format(r.total)} contact(s)</span>
        <button class="btn-ghost" type="button" id="fn-next" ${r.page >= r.pages ? "disabled" : ""}>Suivant</button>
      </div>`;
    const go = (page) => funnelTable(box, { ...qy, page });
    $("#fn-prev", box)?.addEventListener("click", () => go(r.page - 1));
    $("#fn-next", box)?.addEventListener("click", () => go(r.page + 1));
    $("#funnel-filters", box)?.addEventListener("submit", (e) => {
      e.preventDefault();
      const v = (id) => $(id, box).value || undefined;
      funnelTable(box, { page: 1, page_size: qy.page_size, search: v("#fn-search"), level: v("#fn-level"), preview: v("#fn-preview"), offered: v("#fn-offered"), engaged: v("#fn-engaged"), suspended: v("#fn-susp"), sort: v("#fn-sort") || "calls" });
    });
  };
  api("contact_funnel", qy).then(render).catch((e) => { box.innerHTML = alertBox("info", `Parcours commercial indisponible : ${esc(e.message || String(e))}`); });
}

async function profitSection(box) {
  const admin = isAdmin();
  const [st, cur] = await Promise.all([
    api("profit_stats", { days: 30 }).catch((e) => ({ error: e.message || String(e) })),
    q(sb.from("bot_settings").select("contact_budget_mode,contact_max_calls,contact_max_usd,contact_interest_factor,soft_offer_enabled,soft_offer_after_messages,proactive_offer").maybeSingle()).catch(() => null),
  ]);
  const usd = (v, d = 4) => (v === null || v === undefined ? "—" : `$${Number(v).toFixed(d)}`);
  const s = cur || {};
  const hasCols = cur && "contact_budget_mode" in cur;
  const MODE = { off: "Désactivé", simulate: "Simulation (rien ne change pour les contacts)", on: "Actif (suspension « À examiner »)" };
  const revenue = st && !st.error ? Object.entries(st.revenue_by_currency || {}).map(([c, v]) => `${nf.format(v)} ${c}`).join(" · ") : "";
  box.innerHTML = `
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Rentabilité des conversations (30 j)</h2>
      <p>Ventes confirmées uniquement. Les intentions d'achat et les commandes non payées ne sont pas des ventes.</p></div></div>
      ${!st || st.error ? alertBox("info", `Statistiques de rentabilité indisponibles${st?.error ? " : " + esc(st.error) : ""}.`) : `
      <div class="stats-grid">
        ${statCard({ label: "Conversations", value: nf.format(st.conversations), sub: `${nf.format(st.contacts_with_ai)} avec appels IA` })}
        ${statCard({ label: "Coût IA total", value: usd(st.ai_cost_usd), sub: st.ai_unpriced_calls ? `${nf.format(st.ai_unpriced_calls)} appels sans tarif` : `${nf.format(st.ai_calls)} appels` })}
        ${statCard({ label: "Coût IA par contact", value: usd(st.cost_per_contact_usd) })}
        ${statCard({ label: "Contacts avec une offre", value: nf.format(st.contacts_offered), sub: `${nf.format(st.contacts_interested)} intéressés` })}
        ${statCard({ label: "Refus de paiement", value: nf.format(st.contacts_refused), sub: `${nf.format(st.contacts_do_not_contact)} ne plus contacter` })}
        ${statCard({ label: "Suspendus pour budget", value: nf.format(st.contacts_suspended_budget), sub: st.contacts_would_suspend ? `${nf.format(st.contacts_would_suspend)} en simulation` : "" })}
        ${statCard({ label: "Ventes confirmées", value: nf.format(st.confirmed_sales), sub: `${nf.format(st.buyers)} acheteurs` })}
        ${statCard({ label: "Chiffre d'affaires confirmé", value: revenue || (st.revenue_stars ? "—" : "0"), sub: st.revenue_stars ? `${nf.format(st.revenue_stars)} ⭐ (non converti)` : "" })}
        ${statCard({ label: "Coût IA par vente", value: st.confirmed_sales ? usd(st.cost_per_sale_usd) : "aucune vente" })}
        ${statCard({ label: "Marge après coût IA", value: st.margin_usd === null ? "non calculable" : `$${Number(st.margin_usd).toFixed(2)}`, sub: st.margin_usd === null ? "aucun revenu en $ confirmé" : "autres frais non déduits" })}
        ${st.savings_estimate ? statCard({ label: "Économie estimée (seuils actuels)", value: usd(st.savings_estimate.usd), sub: `${nf.format(st.savings_estimate.calls)} appels évitables (${st.savings_estimate.share_of_calls} %) · ${nf.format(st.savings_estimate.contacts)} contacts` }) : ""}
        ${statCard({ label: "À reprendre par un humain", value: nf.format((st.human_review || []).length), sub: "intervention ou intérêt arrêté par le budget" })}
      </div>
      ${st.savings_estimate ? `<p class="hint">Estimation : seuils actuels (${nf.format(st.savings_estimate.limits.maxCalls ?? 0)} appels, $${st.savings_estimate.limits.maxUsd ?? "—"}, ×${st.savings_estimate.limits.interestFactor} si intérêt) appliqués appel par appel aux 30 derniers jours. Ce sont des appels qui n'auraient pas eu lieu, pas un gain réalisé ; les acheteurs confirmés ne sont jamais limités.</p>` : ""}
      <p class="hint">Non déduits de la marge : ${st.unknown_costs.map(esc).join(" ; ")}.${st.unverified_manual_sales ? ` ${nf.format(st.unverified_manual_sales)} vente(s) saisie(s) à la main (${nf.format(st.unverified_manual_cents / 100)}), non vérifiées : exclues.` : ""}${st.contacts_soft_offer ? ` Offres évoquées une fois : ${nf.format(st.contacts_soft_offer)} contact(s).` : ""}</p>
      <details class="advanced"><summary>Coût IA par contact (les plus coûteux)</summary><div class="adv-body">
      ${dataTable({ caption: "Coût IA par contact", empty: "Aucun appel IA sur la période.", rows: st.contacts.filter((c) => c.calls > 0).slice(0, 20), columns: [
        { label: "Contact", render: (c) => esc(c.title || "Sans nom") },
        { label: "Appels IA", cls: "num", render: (c) => nf.format(c.calls) },
        { label: "Coût", cls: "num", render: (c) => usd(c.usd) },
        { label: "Évitables", cls: "num", render: (c) => c.avoidable_calls ? `${nf.format(c.avoidable_calls)} (${usd(c.avoidable_usd)})` : "—" },
        { label: "État", render: (c) => c.buyer ? badge("Acheteur", "ok") : c.suspended === "budget" ? badge("À examiner", "info") : c.suspended ? badge("IA suspendue", "warn") : c.would_suspend ? badge("Suspendu en simulation", "info") : c.offered ? badge("Offre présentée", "") : esc(c.status) },
      ] })}</div></details>
      <details class="advanced" open><summary>Parcours commercial par contact (tous les contacts)</summary><div class="adv-body" id="funnel-box">${loadingState("Chargement des contacts…")}</div></details>
      <details class="advanced"><summary>Conversations à reprendre par un humain (${nf.format((st.human_review || []).length)})</summary><div class="adv-body">
      ${dataTable({ caption: "Conversations à reprendre", empty: "Aucune conversation à reprendre.", rows: st.human_review || [], columns: [
        { label: "Contact", render: (c) => esc(c.title || "Sans nom") },
        { label: "Raison", render: (c) => esc(c.reason) },
        { label: "Appels IA", cls: "num", render: (c) => nf.format(c.calls) },
        { label: "Coût", cls: "num", render: (c) => usd(c.usd) },
      ] })}</div></details>
      <details class="advanced"><summary>Refus explicites (${nf.format((st.refusals || []).length)})</summary><div class="adv-body">
      ${dataTable({ caption: "Refus explicites", empty: "Aucun refus enregistré.", rows: st.refusals || [], columns: [
        { label: "Contact", render: (c) => esc(c.title || "Sans nom") },
        { label: "Catégorie", render: (c) => esc(c.status) },
        { label: "Appels IA (30 j)", cls: "num", render: (c) => nf.format(c.calls) },
        { label: "Coût", cls: "num", render: (c) => usd(c.usd) },
      ] })}</div></details>`}
    </section>
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Budget IA par contact et première offre</h2>
      <p>Indépendant du plafond quotidien. Un client qui a payé n'a pas de limite ; un contact qui a montré un intérêt clair a une limite élargie. Un budget atteint place le contact « À examiner » : ce n'est jamais un « Pas payé ».</p></div>${admin ? "" : badge("Administrateur", "")}</div>
      ${!hasCols ? alertBox("info", "Ces réglages apparaîtront après la mise à jour de la base (migration « budget IA par contact »).") : `
      ${admin ? "" : alertBox("info", "Seul un administrateur peut modifier ces réglages.")}
      <form id="profit"><fieldset style="border:0;padding:0;margin:0" ${admin ? "" : "disabled"}><div class="form-grid">
        <div class="field"><label for="pf-mode">Budget par contact</label><select id="pf-mode">${Object.entries(MODE).map(([k, l]) => `<option value="${k}" ${s.contact_budget_mode === k ? "selected" : ""}>${esc(l)}</option>`).join("")}</select>
          <p class="hint">Commence par la simulation : les contacts qui auraient été suspendus sont comptés ci-dessus, sans rien changer pour eux.</p></div>
        <div class="field"><label for="pf-calls">Appels IA maximum sans achat</label><input id="pf-calls" type="number" min="1" step="1" placeholder="sans limite" value="${esc(String(s.contact_max_calls ?? ""))}"></div>
        <div class="field"><label for="pf-usd">Budget IA maximum par contact ($)</label><input id="pf-usd" type="number" min="0.0001" step="any" placeholder="sans limite" value="${esc(String(s.contact_max_usd ?? ""))}"></div>
        <div class="field"><label for="pf-factor">Multiplicateur si intérêt exprimé</label><input id="pf-factor" type="number" min="1" max="10" step="0.5" value="${esc(String(s.contact_interest_factor ?? 2))}">
          <p class="hint">Achat engagé (demande d'achat explicite, clic sur une offre, paiement commencé) : limite × 3, jamais moins que ce multiplicateur.</p></div>
        <div class="field"><label class="check"><input id="pf-soft" type="checkbox" ${s.soft_offer_enabled ? "checked" : ""}> Évoquer une fois les contenus payants</label>
          <p class="hint">Une seule courte phrase, sans prix ni lien, dans une discussion ordinaire. Jamais après un refus, une demande d'arrêt, un achat, un indice de minorité ou une situation sensible. Les tarifs exacts ne partent que si le contact les demande.</p></div>
        <div class="field"><label class="check"><input id="pf-proactive" type="checkbox" ${s.proactive_offer ? "checked" : ""}> Proposer l'offre d'elle-même, une fois</label>
          <p class="hint">Au même moment, l'offre la moins chère part après la réponse : en Stars (prix et aperçu flouté) si les ventes Stars sont ouvertes, sinon le lien Dropp avec son prix. Le contact achète, refuse (l'IA s'arrête alors) ou l'ignore : tu sais tôt s'il paiera. Jamais après un refus, un achat, une demande d'arrêt, un indice de minorité ou une situation sensible.</p></div>
        <div class="field"><label for="pf-after">Après combien de messages du contact</label><input id="pf-after" type="number" min="2" max="100" step="1" value="${esc(String(s.soft_offer_after_messages ?? 6))}"></div>
      </div>
      <div class="form-actions start"><button class="btn-primary" type="submit">Enregistrer</button></div></fieldset></form>`}
    </section>`;
  funnelTable($("#funnel-box"));
  $("#profit")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const mode = $("#pf-mode").value;
    if (mode === "on" && s.contact_budget_mode !== "on" && !(await confirmDialog({ title: "Activer le budget par contact ?", message: "Les contacts qui atteignent leur budget sans achat ni intérêt clair ne recevront plus de réponse automatique (catégorie « À examiner »). Leurs messages restent visibles et tu peux réactiver l'IA contact par contact.", confirmLabel: "Activer" }))) return;
    await busy(e.submitter, async () => {
      try {
        await api("profit_settings_save", { contact_budget_mode: mode, contact_max_calls: $("#pf-calls").value, contact_max_usd: $("#pf-usd").value, contact_interest_factor: $("#pf-factor").value, soft_offer_enabled: $("#pf-soft").checked, soft_offer_after_messages: $("#pf-after").value, proactive_offer: $("#pf-proactive").checked, confirm_active: mode === "on" });
        toast("Réglages de rentabilité enregistrés"); profitSection(box);
      } catch (err) { fail(err); }
    });
  });
}
