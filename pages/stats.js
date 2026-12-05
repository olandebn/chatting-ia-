// Statistiques : activité, tunnel de conversion. Ventes → Offres & paiements ; coûts IA → Configuration IA › Consommation.
import { sb, state, q, fail } from "../core.js";
import { $, $$, esc, nf, pageHeader, statCard, emptyState, loadingState, segmented, bindSegmented, alertBox } from "../ui.js";

export async function viewStats(main) {
  const ranges = [["24h", "24 h"], ["7d", "7 jours"], ["30d", "30 jours"], ["90d", "90 jours"], ["all", "Depuis le début"], ["custom", "Personnalisé"]];
  const today = new Date().toISOString().slice(0, 10);
  main.innerHTML = `${pageHeader("Statistiques", "Calculées à partir des échanges enregistrés.")}
    <div class="filter-bar">${segmented("ranges", ranges, state.statsRange, "Période")}
      <form class="row ${state.statsRange === "custom" ? "" : "hidden"}" id="custom">
        <label class="sr-only" for="from">Du</label><input type="date" id="from" style="width:auto" value="${state.statsFrom ?? new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)}">
        <label class="sr-only" for="to">Au</label><input type="date" id="to" style="width:auto" value="${state.statsTo ?? today}">
        <button class="btn-primary btn-sm" type="submit">Appliquer</button></form></div>
    <div id="stats-body"></div>
    <p class="hint">Ventes Telegram Stars : <a href="#/app/offres">Offres & paiements</a> · Coûts et consommation IA : <a href="#/app/ia/consommation">Configuration IA › Consommation</a>.</p>`;
  bindSegmented($("#ranges"), (r) => { state.statsRange = r; $("#custom").classList.toggle("hidden", r !== "custom"); if (r !== "custom") loadStats(); });
  $("#custom").addEventListener("submit", (e) => { e.preventDefault(); state.statsFrom = $("#from").value; state.statsTo = $("#to").value; loadStats(); });
  loadStats();
}

async function loadStats() {
  const now = new Date();
  let from, to = now;
  const r = state.statsRange;
  if (r === "24h") from = new Date(now - 864e5);
  else if (r === "7d") from = new Date(now - 7 * 864e5);
  else if (r === "30d") from = new Date(now - 30 * 864e5);
  else if (r === "90d") from = new Date(now - 90 * 864e5);
  else if (r === "all") from = new Date(state.overview.profile.created_at ?? now - 365 * 864e5);
  else { from = new Date(state.statsFrom + "T00:00:00"); to = new Date(state.statsTo + "T23:59:59"); }
  if (r === "all" && !state.overview.profile.created_at) {
    const p = await q(sb.from("profiles").select("created_at").eq("id", state.overview.profile.id).single());
    from = new Date(p.created_at); state.overview.profile.created_at = p.created_at;
  }
  const body = $("#stats-body");
  if (!(from < to)) { body.innerHTML = alertBox("warn", "La date de début doit précéder la date de fin."); return; }
  body.innerHTML = loadingState("Calcul en cours…");
  try {
    const args = { p_from: from.toISOString(), p_to: to.toISOString() };
    const [st, v2, funnel] = await Promise.all([
      q(sb.rpc("get_stats", args)), q(sb.rpc("get_relais_v2_stats", args)),
      q(sb.rpc("get_conversion_funnel", args)).catch(() => null),
    ]);
    const series = st.series ?? [];
    const max = Math.max(1, ...series.map((d) => Math.max(d.received, d.ai_sent + d.owner)));
    const rate = st.received ? Math.round(((st.ai_sent + st.owner) / st.received) * 100) : 0;
    body.innerHTML = `<div class="stats-grid">
      ${statCard({ label: "Messages reçus", value: nf.format(st.received), ic: "chat" })}
      ${statCard({ label: "Réponses de l'assistant", value: nf.format(st.ai_sent), ic: "robot" })}
      ${statCard({ label: "Tes propres réponses", value: nf.format(st.owner), ic: "user" })}
      ${statCard({ label: "Taux de prise en charge", value: rate + " %", sub: "messages reçus ayant eu une réponse" })}
      ${statCard({ label: "Réponses en échec", value: nf.format(v2.failed_replies || 0), tone: v2.failed_replies ? "err" : "", href: "#/app/journaux" })}
      ${statCard({ label: "Paiements confirmés", value: nf.format(v2.confirmed_payments || 0) })}
      ${statCard({ label: "Brouillons préparés", value: nf.format(st.drafts) })}
      ${statCard({ label: "Réponses avec un lien", value: nf.format(st.link_sent) })}
      ${statCard({ label: "Discussions actives", value: nf.format(st.active_chats) })}
    </div>
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Activité par jour</h2></div>
      <div class="legend"><span style="--c:#d6dce6">Reçus</span><span style="--c:var(--brand)">Assistant</span><span style="--c:#8aa0c8">Toi</span></div></div>
      ${series.length ? `<div class="chart" role="img" aria-label="Activité par jour : ${nf.format(st.received)} messages reçus sur la période">${series.map((d) => `
        <div class="col" title="${esc(d.day)} : ${d.received} reçus, ${d.ai_sent} assistant, ${d.owner} toi">
          <i class="r" style="position:absolute;bottom:0;left:0;right:0;height:${(d.received / max) * 100}%;opacity:.8"></i>
          <i class="a" style="position:relative;height:${(d.ai_sent / max) * 100}%"></i>
          <i class="o" style="position:relative;height:${(d.owner / max) * 100}%"></i></div>`).join("")}</div>
        <div class="chart-axis"><span>${esc(series[0].day.split("-").reverse().join("/"))}</span><span>${esc(series[series.length - 1].day.split("-").reverse().join("/"))}</span></div>`
        : emptyState("Pas encore de données sur cette période")}
    </section>
    ${funnelPanel(funnel, from)}`;
  } catch (e) { fail(e); body.innerHTML = ""; }
}

// Tunnel de conversion : uniquement des données enregistrées par le serveur ; aucune valeur estimée présentée comme réelle.
function funnelPanel(f, from) {
  if (!f) return `<section class="panel" style="margin-top:16px"><h2>Tunnel de conversion</h2><p class="hint">Le suivi V4 n'est pas encore activé sur la base.</p></section>`;
  const n = (k) => Number(f[k] || 0);
  const pct = (a, b) => (b ? Math.round((a / b) * 100) + " %" : "—");
  const offers = n("offers_presented") + n("offers_presented_legacy");
  const sinceDate = f.v4_tracking_since ? new Date(f.v4_tracking_since) : null;
  const partial = !sinceDate || sinceDate > from;
  const trackedDays = sinceDate ? (Date.now() - sinceDate.getTime()) / 864e5 : 0;
  const steps = [
    ["Discussions actives", n("active_chats"), null],
    [partial ? "Demandes de contenu (depuis le suivi)" : "Demandes de contenu", n("content_requests"), partial ? null : "active_chats"],
    ["Offres présentées", offers, partial ? null : "content_requests"],
    ["Liens ouverts", n("link_clicks"), null],
    ["Paiements confirmés", n("payments_confirmed"), null],
  ];
  const maxv = Math.max(1, ...steps.map((s) => s[1]));
  const alerts = [];
  const since = sinceDate ? sinceDate.toLocaleDateString("fr-FR") : null;
  if (partial) alerts.push(["info", "Période plus longue que le suivi détaillé : les pourcentages par étape s'afficheront sur une période postérieure au " + (since || "démarrage du suivi") + ".", "Les demandes et offres ne sont classées que depuis l'activation de la V4."]);
  if (n("ai_failed_no_credit") > 0) alerts.push(["danger", `${nf.format(n("ai_failed_no_credit"))} réponses IA perdues faute de crédit chez le fournisseur IA.`, "Source : réponses en échec (code 402 / crédit épuisé)."]);
  if (!partial && trackedDays >= 3 && n("active_chats") >= 20 && n("content_requests") < n("active_chats") * 0.1) alerts.push(["warn", "Beaucoup de conversations, peu de demandes de contenu.", "Source : intentions détectées depuis le " + since + "."]);
  if (n("commercial_requests") > 0 && n("offers_presented") < n("commercial_requests") * 0.5) alerts.push(["warn", `${n("commercial_requests")} contacts ont posé une question commerciale, ${n("offers_presented")} offres présentées.`, "Raisons des offres non présentées : " + Object.entries(f.offers_skipped || {}).map(([k, v]) => `${k} (${v})`).join(", ")]);
  if (offers >= 5 && n("link_clicks") === 0 && n("links_generated") > 0) alerts.push(["warn", "Des offres présentées mais aucun lien ouvert.", "Source : liens suivis. Revoir la présentation ou le prix."]);
  if (n("link_clicks") >= 5 && n("payments_confirmed") === 0) alerts.push(["warn", "Des liens ouverts mais aucun paiement confirmé.", "Friction probable sur Dropp.fans (compte, vérification d'âge, carte). Les paiements Dropp doivent être saisis manuellement tant qu'aucune confirmation automatique n'existe."]);
  if (n("payment_problems") > 0) alerts.push(["warn", `${n("payment_problems")} problème(s) de paiement signalé(s) par des contacts.`, "Source : messages classés « problème de paiement »."]);
  const eur = (c) => (c / 100).toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
  return `<section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Tunnel de conversion</h2>
      <p>${since ? "Suivi détaillé depuis le " + esc(since) + "." : "Le suivi détaillé démarre au premier message traité par la V4."} Les offres et aperçus antérieurs viennent de l'historique existant.</p></div></div>
    <div class="funnel">${steps.map(([label, v, base]) => `<div class="funnel-row"><span>${label}</span>
      <span class="funnel-bar"><i style="width:${Math.max(2, (v / maxv) * 100)}%"></i></span>
      <span class="funnel-val">${nf.format(v)}${base ? ` <small class="muted">(${pct(v, n(base))})</small>` : ""}</span></div>`).join("")}</div>
    <div class="stats-grid">
      ${statCard({ label: "CA confirmé (Dropp saisi + manuel)", value: eur(n("revenue_eur_cents")) })}
      ${statCard({ label: "Panier moyen par client", value: n("paying_contacts") ? eur(n("revenue_eur_cents") / n("paying_contacts")) : "—" })}
      ${statCard({ label: "Clients récurrents", value: nf.format(n("repeat_buyers")) })}
      ${statCard({ label: "Refus respectés", value: nf.format(n("declined")) })}
      ${statCard({ label: "Aperçus gratuits envoyés", value: nf.format(n("previews_sent_legacy")) })}
      ${statCard({ label: "Réponses corrigées (qualité)", value: nf.format(n("quality_fixes")), href: "#/app/ia/fiabilite" })}
    </div>
    ${alerts.length ? `<ul class="diag">${alerts.map(([lvl, t, src]) => `<li class="diag-${lvl}"><strong>${esc(t)}</strong><br><span class="small muted">${esc(src)}</span></li>`).join("")}</ul>` : `<p class="hint">Aucune alerte sur cette période.</p>`}
    <p class="hint">Source Instagram → Telegram : non mesurable automatiquement avec Telegram Business (aucun paramètre de provenance transmis). Elle n'est donc pas affichée.</p>
  </section>`;
}
