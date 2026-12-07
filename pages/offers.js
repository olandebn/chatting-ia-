// Offres & paiements : vue d'ensemble, offres (Stars + liens), transactions, configuration.
// Règle : une commande n'est « payée » que si le serveur l'a confirmée à partir d'un événement Telegram (statuts paid/delivered/delivery_failed).
import { sb, state, q, api, fail, mediaCatalogCall, saveSettings, saveStarsSettingsMerged, ORDER_STATUSES, ORDER_TONES, PAID_STATUSES, isAdmin } from "../core.js";
import { $, $$, esc, icon, toast, nf, fmtDate, pageHeader, tabs, statCard, emptyState, loadingState, errorState, alertBox, badge, segmented, bindSegmented, modal, confirmDialog, dataTable, busy } from "../ui.js";
import { reconcileHtml } from "./conversations.js";
import { ensureStarsPreview, telegramPreviewMock } from "./stars_preview.js";

const TABS = [["apercu", "Vue d'ensemble"], ["offres", "Offres"], ["transactions", "Transactions"], ["configuration", "Configuration"]];
const ORDER_COLS = "id,status,star_count,delivery,created_at,paid_at,telegram_payment_charge_id,tg_message_id,error,chat_id,source,title,chats(title),star_offers(title)";
// Nom du produit vendu : la copie figée d'une vente manuelle, sinon le pack.
export const orderTitle = (o) => o.title || o.star_offers?.title || "Offre supprimée";

export async function viewOffers(main, tab) {
  const active = TABS.some(([k]) => k === tab) ? tab : "apercu";
  window.relaisCrumb?.(active === "apercu" ? "" : TABS.find(([k]) => k === active)[1]);
  main.innerHTML = `${pageHeader("Offres & paiements", "Tes offres Telegram Stars et tes liens de vente, les commandes et leurs paiements confirmés par Telegram.")}
    ${tabs(TABS, active, "#/app/offres", "Sections des offres")}<div id="tab-body">${loadingState()}</div>`;
  const body = $("#tab-body");
  try {
    if (active === "apercu") await overviewTab(body);
    else if (active === "offres") await offersTab(body);
    else if (active === "transactions") await transactionsTab(body);
    else await configTab(body);
  } catch (e) { body.innerHTML = errorState(e.message || String(e)); }
}

const ref = (o) => o.telegram_payment_charge_id
  ? `<span class="mono" title="${esc(o.telegram_payment_charge_id)}">${esc(o.telegram_payment_charge_id.startsWith("paid_media:") ? "média payant" : o.telegram_payment_charge_id.slice(0, 14) + "…")}</span>`
  : `<span class="muted">—</span>`;
const orderRow = { rowAttrs: (o) => `data-order="${esc(o.id)}"` };
const orderColumns = (withRefund) => [
  { label: "Date", render: (o) => `<span class="nowrap">${fmtDate(o.paid_at || o.created_at)}</span>` },
  { label: "Contact", render: (o) => `<a href="#/app/conversations" data-chat="${o.chat_id}">${esc(o.chats?.title || "Contact")}</a>` },
  { label: "Offre", render: (o) => `${esc(orderTitle(o))}${o.source === "manual" ? ` ${badge("manuelle", "info")}` : ""}` },
  { label: "Montant", cls: "num", render: (o) => `${nf.format(o.star_count)} ⭐` },
  { label: "Statut", render: (o) => badge(ORDER_STATUSES[o.status] || o.status, ORDER_TONES[o.status] || "", true) },
  { label: "Référence Telegram", render: ref },
  { label: "Diagnostic", render: (o) => o.error ? `<span style="color:var(--err)">${esc(o.error)}</span>` : `<span class="muted">—</span>` },
  ...(withRefund ? [{ label: "", render: (o) => PAID_STATUSES.includes(o.status) && o.delivery === "invoice_link" ? `<button type="button" class="btn-sm btn-danger" data-refund="${esc(o.id)}">Rembourser</button>` : "" }] : []),
];
function bindOrderLinks(root, reload) {
  $$("[data-chat]", root).forEach((a) => a.addEventListener("click", () => { state.selectedChat = Number(a.dataset.chat); }));
  $$("[data-refund]", root).forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Rembourser cet achat en Stars ?", message: "Telegram rend les Stars à l'acheteur ; l'opération est définitive.", confirmLabel: "Rembourser", danger: true }))) return;
    await busy(b, async () => { try { await api("stars_refund", { order_id: b.dataset.refund }); toast("Remboursement effectué par Telegram"); reload(); } catch (e) { fail(e); } });
  }));
}

// ---------- Vue d'ensemble ----------
async function overviewTab(body) {
  const [orders, dash, profit] = await Promise.all([
    q(sb.from("star_orders").select(ORDER_COLS).order("created_at", { ascending: false }).limit(500)),
    q(sb.rpc("commercial_dashboard", { p_days: 30 })).catch(() => null),
    api("profit_stats", { days: 30 }).catch(() => null),
  ]);
  const s = state.settings;
  const paid = orders.filter((o) => PAID_STATUSES.includes(o.status));
  const stars = paid.reduce((a, o) => a + (Number(o.star_count) || 0), 0);
  const pending = orders.filter((o) => o.status === "offered").length;
  const failures = orders.filter((o) => o.status === "delivery_failed" || (o.error && o.status !== "cancelled")).length;
  body.innerHTML = `${!s.stars_enabled ? alertBox("info", `Ventes en Stars <strong>désactivées</strong> : aucune offre n'est présentée automatiquement${s.stars_test_tg_user_id ? ", sauf au compte de test autorisé" : ""}. <a href="#/app/offres/configuration">Configuration</a>`) : ""}
    <div class="stats-grid" style="margin-top:${s.stars_enabled ? 0 : 16}px">
      ${statCard({ label: "Ventes confirmées", value: nf.format(paid.length), sub: "confirmées par Telegram", tone: paid.length ? "ok" : "", ic: "checkCircle" })}
      ${statCard({ label: "Stars reçues", value: `${nf.format(stars)} ⭐`, sub: "hors remboursements", ic: "star" })}
      ${statCard({ label: "Commandes en attente", value: nf.format(pending), sub: "offre envoyée, non payée", tone: pending ? "warn" : "", href: "#/app/offres/transactions", ic: "clock" })}
      ${statCard({ label: "Échecs de paiement / livraison", value: nf.format(failures), tone: failures ? "err" : "", href: "#/app/offres/transactions", ic: "alert" })}
      ${dash ? statCard({ label: "Offres présentées (30 j)", value: nf.format(dash.offers_presented), sub: `${nf.format(dash.declines)} refus respectés` }) : ""}
      ${dash ? statCard({ label: "Contacts intéressés", value: nf.format(dash.by_status?.INTERESTED || 0), sub: `${nf.format(dash.by_status?.CUSTOMER || 0)} client(s)`, href: "#/app/conversations/offres" }) : ""}
    </div>
    ${salesPanel(paid, stars, profit, s)}
    <section class="card card-flush" style="margin-top:16px"><div class="panel-head" style="padding:16px 20px 0"><div><h2>Dernières transactions</h2><p>Une commande n'est considérée payée qu'après confirmation officielle de Telegram.</p></div>
      <a class="btn btn-sm" href="#/app/offres/transactions">Tout voir</a></div>
      ${dataTable({ caption: "Dernières transactions", rows: orders.slice(0, 8), columns: orderColumns(false), empty: "Aucune commande pour l'instant.", ...orderRow })}</section>
    ${dash ? `<p class="hint">Refus actuels : ${nf.format(dash.by_status?.OFFER_DECLINED || 0)} offre refusée, ${nf.format(dash.by_status?.COMMERCIAL_OPTOUT || 0)} sans sollicitation, ${nf.format(dash.by_status?.DO_NOT_CONTACT || 0)} à ne plus contacter · relances évitées : ${nf.format(dash.followups_avoided)}.</p>` : ""}`;
  bindOrderLinks(body, () => overviewTab(body));
  $("#star-value-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = $("#star-value").value.trim().replace(",", ".");
    const v = raw === "" ? null : Number(raw);
    if (v !== null && !(v >= 0 && v <= 1)) return toast("Valeur entre 0 et 1 USD par Star", true);
    await busy(e.submitter, async () => { try { await saveSettings({ star_value_usd: v }, "Hypothèse enregistrée"); overviewTab(body); } catch (err) { fail(err); } });
  });
}

// Ventes réelles (confirmées par Telegram) séparées des commandes non payées ; aucun montant converti ni deviné.
function salesPanel(paid, stars, profit, s) {
  const top = new Map();
  for (const o of paid) { const k = orderTitle(o); const t = top.get(k) || { n: 0, stars: 0 }; t.n++; t.stars += Number(o.star_count) || 0; top.set(k, t); }
  const topRows = [...top.entries()].sort((a, b) => b[1].n - a[1].n || b[1].stars - a[1].stars);
  const usd = (v, d = 4) => v === null || v === undefined ? "—" : `${Number(v).toFixed(d)} $`;
  const cur = Object.entries(profit?.revenue_by_currency || {});
  const value = s.star_value_usd === null || s.star_value_usd === undefined ? null : Number(s.star_value_usd);
  const aiCost = profit?.ai_cost_usd ?? null;
  const net = value === null || aiCost === null ? null : Math.round((stars * value - aiCost) * 100) / 100;
  return `<div class="grid-2" style="margin-top:16px">
    <section class="panel"><div class="panel-head"><div><h2>Ventes réelles (30 j)</h2><p>Uniquement les paiements confirmés officiellement ; les commandes non payées sont comptées à part.</p></div></div>
      <ul class="list small">
        <li>Chiffre d'affaires en Stars : <strong>${nf.format(profit?.revenue_stars ?? stars)} ⭐</strong></li>
        ${cur.map(([c, v]) => `<li>Chiffre d'affaires ${esc(c)} (paiements confirmés) : <strong>${esc(String(v))} ${esc(c)}</strong></li>`).join("")}
        <li>Ventes confirmées (Stars + autres paiements) : <strong>${nf.format(profit?.confirmed_sales ?? paid.length)}</strong> · acheteurs : ${nf.format(profit?.buyers ?? 0)}</li>
        <li>Ventes Stars par origine : <strong>${nf.format(paid.filter((o) => o.source !== "manual").length)}</strong> par Elyna · <strong>${nf.format(paid.filter((o) => o.source === "manual").length)}</strong> envoyées par toi (${nf.format(paid.filter((o) => o.source === "manual").reduce((a, o) => a + (Number(o.star_count) || 0), 0))} ⭐)</li>
        ${profit?.unverified_manual_sales ? `<li class="muted">${nf.format(profit.unverified_manual_sales)} vente(s) saisie(s) à la main, non vérifiée(s) : exclue(s) des totaux.</li>` : ""}</ul>
      <h3 class="small" style="margin:12px 0 6px">Produits les plus vendus</h3>
      ${topRows.length ? `<ul class="list small">${topRows.slice(0, 5).map(([k, t]) => `<li>${esc(k)} : ${nf.format(t.n)} vente(s), ${nf.format(t.stars)} ⭐</li>`).join("")}</ul>` : `<p class="small muted" style="margin:0">Aucune vente confirmée pour l'instant.</p>`}</section>
    <section class="panel"><div class="panel-head"><div><h2>Coûts IA et rentabilité (30 j)</h2><p>Coût NoTrack mesuré ; la valeur d'une Star est une hypothèse que tu fixes.</p></div></div>
      <ul class="list small">
        <li>Coût IA total : <strong>${usd(aiCost)}</strong>${profit?.ai_unpriced_calls ? ` (${nf.format(profit.ai_unpriced_calls)} appel(s) sans prix connu)` : ""}</li>
        <li>Coût NoTrack par contact : <strong>${usd(profit?.cost_per_contact_usd)}</strong> (${nf.format(profit?.contacts_with_ai ?? 0)} contacts)</li>
        <li>Coût IA par vente : <strong>${usd(profit?.cost_per_sale_usd)}</strong></li>
        <li>Rentabilité estimée : <strong>${net === null ? "hypothèse à renseigner" : `${net.toFixed(2)} $`}</strong>${net === null ? "" : ` = ${nf.format(stars)} ⭐ × ${value} $ − ${usd(aiCost, 2)}`}</li></ul>
      <form id="star-value-form" class="row" style="gap:8px;align-items:end;margin-top:8px">
        <div class="field" style="margin:0"><label for="star-value">Hypothèse : valeur nette d'1 Star pour toi (USD)</label>
          <input id="star-value" inputmode="decimal" placeholder="à vérifier sur ton relevé Telegram" value="${value === null ? "" : esc(String(value))}" style="max-width:220px"></div>
        <button type="submit" class="btn-sm">Enregistrer</button></form>
      <p class="hint">Non déduits : ${esc((profit?.unknown_costs || ["Commission Telegram et conversion des Stars", "Frais de paiement", "Hébergement"]).join(" ; "))}. Aucune conversion n'est faite automatiquement.</p></section></div>`;
}

// ---------- Offres ----------
async function offersTab(body) {
  const okLinks = !!state.overview.plan?.buy;
  const [offers, media, links] = await Promise.all([
    q(sb.from("star_offers").select("id,title,description,star_count,delivery,active,adult_only,required_media,star_offer_media(media_id,position)").eq("archived", false).order("star_count")).catch(() => null),
    q(sb.from("media_items").select("id,storage_path,tier,caption,description,active").eq("tier", "paid").order("id")).catch(() => []),
    q(sb.from("links").select("*").order("created_at", { ascending: false })),
  ]);
  const mediaName = (m) => esc(m.caption || m.description || String(m.storage_path).split("/").pop());
  body.innerHTML = `<section class="card card-flush"><div class="panel-head" style="padding:16px 20px 0"><div><h2>Offres Telegram Stars</h2>
      <p>Le contact paie sans quitter Telegram. Rien n'est livré avant la confirmation officielle de Telegram. Les contenus 18+ ne sont jamais vendus en Stars.</p></div>
      <button type="button" class="btn-primary btn-sm" id="new-offer" ${offers ? "" : "disabled"}>${icon("plus")}Nouvelle offre</button></div>
      ${offers === null ? `<p class="hint" style="padding:0 20px 16px">Indisponible tant que la migration Stars n'est pas appliquée.</p>` : dataTable({ caption: "Offres Stars", rows: offers, empty: "Aucune offre. Crée une offre et lie-lui des photos payantes.", rowAttrs: (o) => `data-offer="${o.id}"`, columns: [
        { label: "Offre", render: (o) => `<div class="cell-title">${esc(o.title)}</div><div class="cell-sub">${esc(o.description)}</div>` },
        { label: "Prix", cls: "num", render: (o) => `${nf.format(o.star_count)} ⭐` },
        { label: "Livraison", render: (o) => o.delivery === "paid_media" ? `Média payant Telegram<div class="cell-sub" style="color:var(--warn)">non vérifiable : ne peut pas être publié</div>` : "Photos livrées après paiement" },
        { label: "Photos", cls: "num", render: (o) => `${(o.star_offer_media || []).length} / ${o.required_media ?? 1}${o.adult_only ? `<div class="cell-sub">18+ : non vendu en Stars</div>` : ""}` },
        { label: "Statut", render: (o) => `<label class="switch"><input type="checkbox" data-st-active="${o.id}" ${o.active ? "checked" : ""}><span class="track"></span><span class="sr-only">Offre active</span>${o.active ? "Active" : "Inactive"}</label>` },
        { label: "", render: (o) => `<div class="row" style="flex-wrap:nowrap;justify-content:flex-end"><button type="button" class="btn-sm" data-st-preview="${o.id}" ${(o.star_offer_media || []).length ? "" : "disabled"}>${icon("eye")}Aperçu</button><button type="button" class="btn-sm" data-st-edit="${o.id}">${icon("edit")}Modifier</button><button type="button" class="btn-ghost btn-icon btn-danger" data-st-del="${o.id}" aria-label="Supprimer l'offre ${esc(o.title)}">${icon("trash")}</button></div>` },
      ] })}</section>
    <section class="card card-flush" style="margin-top:16px"><div class="panel-head" style="padding:16px 20px 0"><div><h2>Liens de vente externes</h2>
      <p>L'assistant n'utilise que ces liens, n'invente aucun prix, ne prend aucun paiement et n'insiste pas après un refus.</p></div>
      <button type="button" class="btn-sm" id="new-link" ${okLinks ? "" : "disabled"}>${icon("plus")}Ajouter un lien</button></div>
      ${okLinks ? "" : `<div style="padding:0 20px">${alertBox("info", `Les liens de vente sont réservés aux abonnements Pro et Scale. <a href="#/app/parametres">Voir les abonnements</a>`)}</div>`}
      ${dataTable({ caption: "Liens de vente", rows: links, empty: "Aucun lien enregistré.", rowAttrs: (l) => `data-link="${l.id}"`, columns: [
        { label: "Offre", render: (l) => `<div class="cell-title">${esc(l.title)}${l.adult_only ? " " + badge("18+", "warn") : ""}</div>${l.description ? `<div class="cell-sub">${esc(l.description)}</div>` : ""}` },
        { label: "Prix affiché", render: (l) => esc(l.price_label || "—") },
        { label: "Lien", render: (l) => `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" style="overflow-wrap:anywhere">${esc(l.url)}</a>` },
        { label: "Statut", render: (l) => `<label class="switch"><input type="checkbox" data-link-active="${l.id}" ${l.active ? "checked" : ""}><span class="track"></span><span class="sr-only">Lien actif</span>${l.active ? "Actif" : "Inactif"}</label>` },
        { label: "", render: (l) => `<button type="button" class="btn-ghost btn-icon btn-danger" data-link-del="${l.id}" aria-label="Supprimer le lien ${esc(l.title)}">${icon("trash")}</button>` },
      ] })}</section>`;
  const reload = () => offersTab(body);

  const offerForm = (o) => {
    const selected = new Set((o?.star_offer_media || []).map((x) => x.media_id));
    const { el, close } = modal({ title: o ? "Modifier l'offre" : "Nouvelle offre Stars", size: "lg",
      body: `<form id="st-form" class="form-grid">
        <div class="field"><label for="st-title">Titre (32 caractères max)</label><input id="st-title" maxlength="32" required value="${esc(o?.title || "")}"></div>
        <div class="field"><label for="st-stars">Prix en Stars</label><input id="st-stars" type="number" min="1" max="10000" required value="${o?.star_count ?? ""}"></div>
        <div class="field wide"><label for="st-desc">Description affichée avant l'achat (255 caractères max)</label><input id="st-desc" maxlength="255" required value="${esc(o?.description || "")}"></div>
        <div class="field"><label for="st-delivery">Livraison</label><select id="st-delivery"><option value="invoice_link" ${o?.delivery !== "paid_media" ? "selected" : ""}>Photos livrées après paiement (paiement confirmé au bot)</option><option value="paid_media" ${o?.delivery === "paid_media" ? "selected" : ""}>Média payant Telegram (non vérifiable, ne peut pas être publié)</option></select></div>
        <div class="field"><label for="st-count">Nombre de photos</label><input id="st-count" type="number" min="1" max="20" required value="${o?.required_media ?? 1}"></div>
        <div class="field" style="align-self:end"><label class="check"><input type="checkbox" id="st-adult" ${o?.adult_only ? "checked" : ""}> Réservé aux adultes (ne sera pas vendu en Stars)</label></div>
        <fieldset class="wide" style="border:1px solid var(--border);border-radius:var(--r);padding:10px 12px;margin:0"><legend class="small" style="padding:0 4px">Médias payants inclus (10 max)</legend>
          ${media.length ? `<div class="media-grid" style="grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:8px">${media.map((m) => `<label class="check" style="margin:0;align-items:center"><input type="checkbox" name="st-media" value="${m.id}" ${selected.has(m.id) ? "checked" : ""}> <span>${mediaName(m)}${m.active ? "" : ' <span class="muted">(inactif)</span>'}</span></label>`).join("")}</div>`
            : `<p class="small muted" style="margin:0">Ajoute d'abord des photos « Payante » dans la <a href="#/app/medias">Bibliothèque média</a>.</p>`}</fieldset>
        <p class="hint wide">Le client paie avec le bouton Telegram Stars ; les photos partent dans la conversation dès que Telegram confirme le paiement au bot, chacune une seule fois. Une offre n'est publiable que si elle contient exactement le nombre de photos annoncé. Pour ajouter des photos simplement : <a href="#/app/medias/produits">Bibliothèque média › Produits Stars</a>.</p></form>`,
      foot: `<button type="button" data-close>Annuler</button><button type="submit" form="st-form" class="btn-primary">${o ? "Enregistrer" : "Créer l'offre"}</button>` });
    $("#st-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const ids = $$('input[name="st-media"]:checked', el).map((x) => Number(x.value));
      if (!ids.length) return toast("Choisis au moins un média payant", true);
      if (ids.length > 20) return toast("20 photos maximum par offre", true);
      const fields = { title: $("#st-title", el).value.trim(), description: $("#st-desc", el).value.trim(), star_count: Number($("#st-stars", el).value), delivery: $("#st-delivery", el).value, adult_only: $("#st-adult", el).checked, required_media: Number($("#st-count", el).value) };
      if (ids.length > fields.required_media) return toast(`${ids.length} photos cochées pour ${fields.required_media} annoncée(s)`, true);
      await busy($('[form="st-form"]', el), async () => {
        try {
          let id = o?.id;
          // Seules les différences sont écrites : une offre publiée et toujours complète reste en vente.
          if (o) await q(sb.from("star_offers").update({ ...fields, updated_at: new Date().toISOString() }).eq("id", o.id));
          else id = (await q(sb.from("star_offers").insert({ user_id: state.session.user.id, ...fields, active: false }).select("id").single())).id;
          const removed = [...selected].filter((m) => !ids.includes(m)), added = ids.filter((m) => !selected.has(m));
          if (removed.length) await q(sb.from("star_offer_media").delete().eq("offer_id", id).in("media_id", removed));
          if (added.length) { const start = (o?.star_offer_media || []).reduce((mx, x) => Math.max(mx, x.position + 1), 0); await q(sb.from("star_offer_media").insert(added.map((media_id, i) => ({ offer_id: id, media_id, position: start + i })))); }
          toast(o ? "Offre enregistrée" : "Offre créée"); close(); reload();
        } catch (err) { fail(err); }
      });
    });
  };
  // Aperçu flouté de l'offre : ce que verra le contact. Préparé ici une fois, puis réutilisé par chaque envoi.
  const previewDialog = async (o) => {
    const { el } = modal({ title: `Aperçu · ${o.title}`, sub: "Ce que verra le contact dans Telegram", body: `<div id="stp-body"><p class="muted">Préparation de l'aperçu flouté…</p></div>`,
      foot: `<button type="button" id="stp-redo" disabled>Refaire l'aperçu</button><button type="button" class="btn-primary" data-close>Fermer</button>` });
    let urlById = new Map();
    const ids = (o.star_offer_media || []).slice().sort((a, b) => a.position - b.position).map((x) => Number(x.media_id))
      .filter((id) => media.some((m) => m.id === id && m.active));
    const show = async (force) => {
      $("#stp-redo", el).disabled = true;
      try {
        if (!urlById.size) urlById = new Map(((await mediaCatalogCall({ action: "list" })).items || []).map((m) => [Number(m.id), m.url]));
        const url = await ensureStarsPreview(ids, urlById, { force });
        if (document.contains(el)) $("#stp-body", el).innerHTML = `${telegramPreviewMock(url, ids.length, o.star_count)}
          <p class="hint" style="margin-top:12px">Image floutée fabriquée à partir de tes photos réduites à quelques pixels : l'original n'est jamais envoyé avant paiement. Les conditions d'achat s'affichent sur l'écran de paiement Telegram.</p>`;
      } catch (err) { if (document.contains(el)) $("#stp-body", el).innerHTML = alertBox("err", `Aperçu indisponible : ${esc(err.message)}. L'offre partirait sans image.`); }
      if (document.contains(el)) $("#stp-redo", el).disabled = false;
    };
    $("#stp-redo", el).addEventListener("click", () => show(true));
    show(false);
  };
  $$("[data-st-preview]", body).forEach((b) => b.addEventListener("click", () => previewDialog(offers.find((o) => String(o.id) === b.dataset.stPreview))));
  $("#new-offer")?.addEventListener("click", () => offerForm(null));
  $$("[data-st-edit]", body).forEach((b) => b.addEventListener("click", () => offerForm(offers.find((o) => String(o.id) === b.dataset.stEdit))));
  $$("[data-st-active]", body).forEach((cb) => cb.addEventListener("change", async () => {
    try { await q(sb.from("star_offers").update({ active: cb.checked, updated_at: new Date().toISOString() }).eq("id", Number(cb.dataset.stActive))); toast(cb.checked ? "Offre activée" : "Offre désactivée"); reload(); } catch (err) { fail(err); cb.checked = !cb.checked; }
  }));
  $$("[data-st-del]", body).forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Supprimer cette offre ?", message: "Les commandes passées restent enregistrées.", confirmLabel: "Supprimer", danger: true }))) return;
    try { await q(sb.from("star_offers").delete().eq("id", Number(b.dataset.stDel))); toast("Offre supprimée"); reload(); } catch (err) { fail(err); }
  }));
  $("#new-link")?.addEventListener("click", () => {
    const { el, close } = modal({ title: "Ajouter un lien de vente",
      body: `<form id="link-form">
        <div class="field"><label for="l-title">Nom de l'offre</label><input id="l-title" required maxlength="120" placeholder="Ex. : Programme 4 semaines"></div>
        <div class="field"><label for="l-url">Lien</label><input id="l-url" type="url" required placeholder="https://…"></div>
        <div class="field"><label for="l-price">Prix affiché (facultatif)</label><input id="l-price" maxlength="40" placeholder="Ex. : 29 €"></div>
        <div class="field"><label for="l-desc">Quand le proposer</label><textarea id="l-desc" maxlength="500" rows="3" placeholder="Ex. : Quand quelqu'un demande comment travailler avec moi."></textarea></div>
        <label class="check"><input type="checkbox" id="l-adult"> Offre réservée aux adultes (18+)</label>
        <p class="hint">Les offres 18+ restent désactivées dans les réponses IA tant que la vérification d'âge n'est pas intégrée.</p></form>`,
      foot: `<button type="button" data-close>Annuler</button><button type="submit" form="link-form" class="btn-primary">Ajouter le lien</button>` });
    $("#link-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      await busy($('[form="link-form"]', el), async () => {
        try {
          await q(sb.from("links").insert({ title: $("#l-title", el).value.trim(), url: $("#l-url", el).value.trim(), price_label: $("#l-price", el).value.trim() || null, description: $("#l-desc", el).value.trim() || null, adult_only: $("#l-adult", el).checked }));
          toast("Lien ajouté"); close(); reload();
        } catch (err) { fail(err); }
      });
    });
  });
  $$("[data-link-active]", body).forEach((cb) => cb.addEventListener("change", () =>
    q(sb.from("links").update({ active: cb.checked }).eq("id", Number(cb.dataset.linkActive))).then(() => { toast(cb.checked ? "Lien activé" : "Lien désactivé"); reload(); }).catch((e) => { fail(e); cb.checked = !cb.checked; })));
  $$("[data-link-del]", body).forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Supprimer ce lien ?", message: "L'assistant ne pourra plus le proposer.", confirmLabel: "Supprimer", danger: true }))) return;
    try { await q(sb.from("links").delete().eq("id", Number(b.dataset.linkDel))); toast("Lien supprimé"); reload(); } catch (e) { fail(e); }
  }));
}

// ---------- Transactions ----------
async function transactionsTab(body) {
  const orders = await q(sb.from("star_orders").select(ORDER_COLS).order("created_at", { ascending: false }).limit(500));
  const groups = { all: () => true, paid: (o) => PAID_STATUSES.includes(o.status), pending: (o) => o.status === "offered", failed: (o) => o.status === "delivery_failed" || (!!o.error && o.status !== "cancelled"), refunded: (o) => o.status === "refunded", cancelled: (o) => o.status === "cancelled" };
  const count = (k) => orders.filter(groups[k]).length;
  let f = "all";
  body.innerHTML = `<div class="filter-bar">${segmented("tx-filter", [["all", "Toutes", count("all")], ["paid", "Payées", count("paid")], ["pending", "En attente", count("pending")], ["failed", "Échecs", count("failed")], ["refunded", "Remboursées", count("refunded")], ["cancelled", "Annulées", count("cancelled")]], f, "Filtrer les transactions")}
      <div class="grow"></div>${isAdmin() ? `<button type="button" class="btn-sm" id="reconcile">${icon("refresh")}Vérifier les paiements Telegram</button>` : ""}</div>
    <div id="recon" role="status"></div>
    <section class="card card-flush" id="tx-table"></section>
    <p class="hint">Statuts posés par le serveur à partir des événements Telegram (paiement réussi, achat de média payant, remboursement). Une déclaration du contact ne change jamais un statut. Les achats de médias payants Telegram ne sont pas remboursables depuis le tableau de bord.</p>`;
  const draw = () => { $("#tx-table").innerHTML = dataTable({ caption: "Transactions", rows: orders.filter(groups[f]), columns: orderColumns(true), empty: "Aucune transaction dans cette catégorie.", ...orderRow }); bindOrderLinks($("#tx-table"), () => transactionsTab(body)); };
  bindSegmented($("#tx-filter"), (v) => { f = v; draw(); });
  $("#reconcile")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    $("#recon").innerHTML = loadingState("Interrogation de Telegram…");
    try { $("#recon").innerHTML = `<div class="panel" style="margin-bottom:14px">${reconcileHtml(await api("stars_reconcile"))}</div>`; }
    catch (err) { $("#recon").innerHTML = ""; fail(err); }
  }));
  draw();
}

// ---------- Configuration ----------
async function configTab(body) {
  const saved = await q(sb.from("bot_settings").select("*").maybeSingle());
  if (saved) Object.assign(state.settings, saved);
  const s = state.settings, admin = isAdmin(), okLinks = !!state.overview.plan?.buy;
  body.innerHTML = `<div class="grid-2">
    <section class="panel"><div class="panel-head"><div><h2>Ventes en Telegram Stars</h2><p>Activation commerciale, conditions et assistance paiement.</p></div>${badge(s.stars_enabled ? "Activé" : "Désactivé", s.stars_enabled ? "ok" : "warn", true)}</div>
      ${admin ? "" : alertBox("info", "Seul un administrateur peut modifier ces réglages.")}
      <form id="stars-settings"><fieldset style="border:0;padding:0;margin:0" ${admin ? "" : "disabled"}>
        <label class="switch" style="margin-bottom:14px"><input type="checkbox" id="st-enabled" ${s.stars_enabled ? "checked" : ""}><span class="track"></span>Activer les offres en Stars (mode Automatique)</label>
        <div class="field"><label for="st-terms">Conditions d'achat (affichées avant l'achat et via /terms)</label>
          <textarea id="st-terms" rows="3" maxlength="600" placeholder="Contenus numériques livrés dans la discussion après paiement. Aide : /paysupport">${esc(s.stars_terms_text || "")}</textarea></div>
        <div class="field"><label for="st-support">Réponse à /paysupport</label><textarea id="st-support" rows="3" maxlength="600">${esc(s.stars_support_text || "")}</textarea></div>
        <div class="field"><label for="st-testid">Compte de test autorisé (identifiant Telegram numérique)</label>
          <input id="st-testid" inputmode="numeric" placeholder="ex. 123456789 — ton second compte uniquement" value="${esc(String(s.stars_test_tg_user_id ?? ""))}">
          <p class="hint">Seul ce compte peut recevoir une offre envoyée à la main depuis Conversations, et seulement par un administrateur. Ne mets jamais l'identifiant d'un client. Laisse vide pour couper tout envoi de test.</p></div>
        <div class="form-actions start"><button class="btn-primary" type="submit">Enregistrer</button></div></fieldset></form></section>
    <div class="stack">
      <section class="panel"><div class="panel-head"><div><h2>Liens de vente</h2><p>Autoriser l'assistant à proposer tes liens externes.</p></div></div>
        <label class="switch"><input type="checkbox" id="buy-on" ${s.buy_enabled ? "checked" : ""} ${okLinks ? "" : "disabled"}><span class="track"></span>Proposer mes liens</label>
        ${okLinks ? "" : `<p class="hint">Réservé aux abonnements Pro et Scale.</p>`}</section>
      <section class="panel"><div class="panel-head"><div><h2>Vérification des paiements</h2><p>Garde-fous actifs côté serveur, non modifiables ici.</p></div>${badge("Protégé", "ok", true)}</div>
        <ul class="list small">
          <li>Une commande n'est payée qu'après l'événement Telegram de paiement réussi ; rien n'est livré avant.</li>
          <li>Les médias ne sont jamais débloqués sur simple déclaration du contact.</li>
          <li>Les contenus 18+ ne sont jamais vendus en Stars.</li>
          <li>Ventes désactivées : seul le compte de test autorisé peut recevoir une offre, envoyée à la main par un administrateur.</li></ul>
        ${admin ? `<div class="form-actions start"><button type="button" class="btn-sm" id="reconcile">${icon("refresh")}Vérifier les paiements Telegram</button></div><div id="recon" role="status"></div>` : ""}</section>
      <p class="hint">Budget et plafonds IA : <a href="#/app/ia/consommation">Configuration IA › Consommation</a>.</p>
    </div></div>`;
  $("#stars-settings").addEventListener("submit", async (e) => {
    e.preventDefault();
    const testId = $("#st-testid").value.trim();
    if (testId && !/^\d{5,15}$/.test(testId)) return toast("Identifiant Telegram : chiffres uniquement (pas de @pseudo)", true);
    if ($("#st-enabled").checked && !s.stars_enabled && !(await confirmDialog({ title: "Activer les ventes en Stars ?", message: "En mode Automatique, l'assistant pourra présenter une offre aux contacts qui demandent explicitement un prix ou un achat.", confirmLabel: "Activer" }))) return;
    await busy(e.submitter, async () => {
      try {
        const r = await saveStarsSettingsMerged({ stars_enabled: $("#st-enabled").checked, stars_terms_text: $("#st-terms").value.trim() || null, stars_support_text: $("#st-support").value.trim() || null, stars_test_tg_user_id: testId || null });
        toast(r.stars_enabled ? "Réglages enregistrés : ventes Stars activées" : "Réglages enregistrés : ventes Stars désactivées"); configTab(body);
      } catch (err) { fail(err); }
    });
  });
  $("#buy-on").addEventListener("change", (e) => saveSettings({ buy_enabled: e.target.checked }, e.target.checked ? "Liens de vente activés" : "Liens de vente désactivés").catch((err) => { fail(err); e.target.checked = !e.target.checked; }));
  $("#reconcile")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    $("#recon").innerHTML = loadingState("Interrogation de Telegram…");
    try { $("#recon").innerHTML = reconcileHtml(await api("stars_reconcile")); } catch (err) { $("#recon").innerHTML = ""; fail(err); }
  }));
}
