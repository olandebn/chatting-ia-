// Bibliothèque média : catalogue IA (gratuit / payant), photo d'aperçu, coffre privé.
// Protections conservées : quotas et anti-répétition côté serveur ; « envoyée » = confirmé par Telegram (media_send_history.sent).
import { sb, state, q, fail, previewSalesCall, mediaCatalogCall, isAdmin } from "../core.js";
import { $, $$, esc, icon, toast, nf, fmtDate, pageHeader, tabs, statCard, emptyState, loadingState, errorState, alertBox, badge, searchInput, segmented, bindSegmented, modal, drawer, confirmDialog, promptDialog, dataTable, busy } from "../ui.js";

const TABS = [["catalogue", "Catalogue IA"], ["produits", "Produits Stars"], ["apercu", "Photo d'aperçu"], ["coffre", "Coffre privé"]];
const DESC_HINT = "Mots reconnus : selfie, de face, de dos, miroir, visage / portrait / sourire, tenue / robe / jupe / pyjama, lingerie / maillot, pieds. Sans mot correspondant, l'IA répond honnêtement qu'elle n'a pas ce type de photo.";

// Mots-clés en un clic : exactement le vocabulaire que l'IA reconnaît (truth.ts DESC_RE). Rien n'est rempli automatiquement :
// c'est au propriétaire de choisir ce que la photo montre vraiment.
const DESC_TAGS = [["selfie", "Selfie"], ["miroir", "Miroir"], ["de face", "De face"], ["de dos", "De dos"], ["portrait", "Visage"], ["tenue", "Tenue"], ["lingerie", "Lingerie"], ["ambiance", "Ambiance…"]];
const tagChips = (target) => `<div class="row" role="group" aria-label="Ajouter un mot-clé à la description" style="gap:6px;flex-wrap:wrap;margin-top:6px">${DESC_TAGS.map(([w, l]) => `<button type="button" class="btn-sm" data-tag="${esc(w)}" data-target="${target}">+ ${esc(l)}</button>`).join("")}</div>`;
function bindTagChips(root) {
  $$("[data-tag]", root).forEach((b) => b.addEventListener("click", () => {
    const f = $(`#${b.dataset.target}`, root); if (!f) return;
    const cur = f.value.trim(), w = b.dataset.tag;
    if (!cur.toLowerCase().split(/\s*,\s*/).includes(w)) f.value = `${cur ? `${cur}, ` : ""}${w}${w === "ambiance" ? " " : ""}`.slice(0, 300);
    f.focus(); f.setSelectionRange(f.value.length, f.value.length);
  }));
}

export async function viewMedia(main, tab) {
  const active = TABS.some(([k]) => k === tab) ? tab : "catalogue";
  window.relaisCrumb?.(active === "catalogue" ? "" : TABS.find(([k]) => k === active)[1]);
  main.innerHTML = `${pageHeader("Bibliothèque média", "Les photos que l'IA peut envoyer, la photo d'aperçu et ton coffre privé, au même endroit.",
    active === "catalogue" ? `<button type="button" class="btn-primary" id="add-media">${icon("upload")}Ajouter un média</button>` : "")}
    ${tabs(TABS, active, "#/app/medias", "Sections de la bibliothèque")}<div id="tab-body"></div>`;
  const body = $("#tab-body");
  if (active === "catalogue") return catalogTab(body);
  if (active === "produits") return productsTab(body);
  if (active === "apercu") return previewTab(body);
  return vaultTab(body);
}

// ---------- Catalogue IA ----------
const mediaName = (m) => {
  if (m.caption) return m.caption;
  const file = String(m.storage_path || "").split("/").pop();
  // Les fichiers importés portent un identifiant technique : on affiche un libellé lisible.
  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(file) ? `${m.tier === "paid" ? "Média payant" : "Média"} sans titre` : file;
};
async function catalogTab(body) {
  body.innerHTML = loadingState("Chargement du catalogue…");
  let items;
  try { ({ items } = await mediaCatalogCall({ action: "list" })); items = items ?? []; }
  catch (e) { body.innerHTML = errorState("Catalogue indisponible : " + e.message, "retry"); $("#retry").addEventListener("click", () => catalogTab(body)); return; }
  const n = {
    free: items.filter((m) => m.tier === "free" && m.active).length, paid: items.filter((m) => m.tier === "paid" && m.active).length,
    inactive: items.filter((m) => !m.active).length, never: items.filter((m) => !Number(m.sent_count)).length,
    nodesc: items.filter((m) => !m.description).length,
  };
  let filter = "all", view = localStorage.getItem("relais.mediaView") || "grid";
  body.innerHTML = `<div class="stats-grid" style="margin-bottom:16px">
      ${statCard({ label: "Gratuites actives", value: nf.format(n.free), sub: "l'IA peut les envoyer", ic: "image" })}
      ${statCard({ label: "Payantes actives", value: nf.format(n.paid), sub: "après paiement confirmé", ic: "lock" })}
      ${statCard({ label: "Inactives", value: nf.format(n.inactive), sub: "réservées, jamais envoyées", ic: "pause" })}
      ${statCard({ label: "Jamais envoyées", value: nf.format(n.never), ic: "clock" })}
      ${statCard({ label: "Sans description", value: nf.format(n.nodesc), tone: n.nodesc ? "warn" : "", sub: n.nodesc ? "l'IA ne peut pas les choisir précisément" : "toutes décrites", ic: "edit" })}
    </div>
    <details class="advanced" style="margin-bottom:14px"><summary>Comment l'IA utilise ces médias</summary><div class="adv-body small">
      <p><strong>Gratuite</strong> : envoyée quand un contact demande une photo (parcours automatique activé dans <a href="#/app/automatisations">Automatisations</a>). Jamais deux fois la même au même contact, une seule par contact et par jour. Seuls les envois confirmés par Telegram comptent.</p>
      <p><strong>Payante</strong> : livrée uniquement après un paiement réellement confirmé (Telegram Stars ou paiement enregistré), jamais sur simple déclaration du contact. Elle se lie à une offre dans <a href="#/app/offres/offres">Offres & paiements</a>.</p>
      <p><strong>Inactive</strong> : conservée mais réservée ; l'IA ne l'envoie pas.</p>
      <p style="margin:0"><strong>Photo d'aperçu</strong> : fichier séparé envoyé à la main, géré dans l'onglet « Photo d'aperçu ». Le coffre privé n'est jamais partagé.</p></div></details>
    <div class="filter-bar">${searchInput("mc-search", "Légende, description, fichier…", "Rechercher un média")}
      ${segmented("mc-filter", [["all", "Tous", items.length], ["free", "Gratuit", n.free], ["paid", "Payant", n.paid], ["inactive", "Inactif", n.inactive], ["never", "Jamais envoyées", n.never]], filter, "Filtrer les médias")}
      <div class="segmented" role="group" aria-label="Affichage" id="mc-view"><button type="button" data-v="grid" aria-pressed="${view === "grid"}" aria-label="Grille">${icon("grid")}</button><button type="button" data-v="list" aria-pressed="${view === "list"}" aria-label="Liste">${icon("rows")}</button></div></div>
    <div id="mc-items"></div>`;
  const visible = () => {
    const s = $("#mc-search").value.trim().toLowerCase();
    return items.filter((m) => {
      if (filter === "free" && !(m.tier === "free" && m.active)) return false;
      if (filter === "paid" && !(m.tier === "paid" && m.active)) return false;
      if (filter === "inactive" && m.active) return false;
      if (filter === "never" && Number(m.sent_count)) return false;
      return !s || [m.caption, m.description, m.storage_path].filter(Boolean).join(" ").toLowerCase().includes(s);
    });
  };
  const typeBadges = (m) => `${m.tier === "paid" ? badge("Payant", "info") : badge("Gratuit", "ok")}${(m.offer_ids || []).length ? badge("Stars", "warn") : ""}${m.active ? "" : badge("Inactif", "")}${m.active && m.missing ? badge("Fichier introuvable : plus proposé", "err") : ""}`;
  const draw = () => {
    const list = visible(), box = $("#mc-items");
    if (!items.length) { box.innerHTML = emptyState("Aucun média", "Sans média, l'IA dit simplement qu'elle n'a pas de photo à envoyer.", `<button type="button" class="btn-primary btn-sm" id="empty-add">${icon("upload")}Ajouter un média</button>`, "image"); $("#empty-add").addEventListener("click", () => addMedia(() => catalogTab(body))); return; }
    if (!list.length) { box.innerHTML = emptyState("Aucun média ne correspond", "Modifie la recherche ou le filtre."); return; }
    box.innerHTML = view === "grid"
      ? `<div class="media-grid">${list.map((m) => `<article class="media-card ${m.active ? "" : "inactive"}">
          <button type="button" class="media-thumb" data-open="${m.id}" aria-label="Modifier ${esc(mediaName(m))}">${m.url ? `<img src="${esc(m.url)}" alt="" loading="lazy">` : "Aperçu indisponible"}<span class="badges">${typeBadges(m)}</span></button>
          <div class="media-body"><div class="title" title="${esc(mediaName(m))}">${esc(mediaName(m))}</div>
            <div class="desc ${m.description ? "" : "missing"}">${m.description ? esc(m.description) : "Description manquante"}</div>
            <div class="meta">${Number(m.sent_count) ? `Envoyée ${nf.format(m.sent_count)} fois (confirmé)` : "Jamais envoyée"}</div></div></article>`).join("")}</div>`
      : `<section class="card card-flush media-list">${dataTable({ caption: "Médias", rows: list, rowAttrs: (m) => `class="clickable" data-open="${m.id}" tabindex="0"`, columns: [
          { label: "Média", render: (m) => `<div class="row" style="flex-wrap:nowrap">${m.url ? `<img class="thumb-sm" src="${esc(m.url)}" alt="" loading="lazy">` : `<span class="thumb-sm"></span>`}<span class="cell-title">${esc(mediaName(m))}</span></div>` },
          { label: "Type", render: typeBadges },
          { label: "Description interne", render: (m) => m.description ? esc(m.description) : `<span style="color:var(--warn)">Manquante</span>` },
          { label: "Envois confirmés", cls: "num", render: (m) => nf.format(m.sent_count || 0) },
          { label: "Ajouté", render: (m) => `<span class="nowrap">${fmtDate(m.created_at, false)}</span>` },
        ] })}</section>`;
    $$("[data-open]", box).forEach((el) => {
      const go = () => editMedia(items.find((m) => String(m.id) === el.dataset.open), () => catalogTab(body));
      el.addEventListener("click", go);
      if (el.tagName === "TR") el.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    });
  };
  $("#mc-search").addEventListener("input", draw);
  bindSegmented($("#mc-filter"), (v) => { filter = v; draw(); });
  bindSegmented($("#mc-view"), (v) => { view = v; localStorage.setItem("relais.mediaView", v); draw(); });
  $("#add-media")?.replaceWith($("#add-media").cloneNode(true));
  $("#add-media")?.addEventListener("click", () => addMedia(() => catalogTab(body)));
  draw();
}

function addMedia(done) {
  const { el, close } = modal({ title: "Ajouter un média", sub: "JPG, PNG ou WebP, 5 Mo maximum. Image dont tu possèdes les droits.",
    body: `<form id="mc-upload" class="stack">
      <div class="field"><label for="mc-file">Fichier</label><input type="file" id="mc-file" accept="image/jpeg,image/png,image/webp" required></div>
      <div class="field"><label for="mc-tier">Type</label><select id="mc-tier"><option value="free">Gratuite — l'IA peut l'envoyer sur demande</option><option value="paid">Payante — livrée après paiement confirmé</option></select></div>
      <div class="field"><label for="mc-description">Description interne (jamais envoyée)</label><input id="mc-description" maxlength="300" placeholder="ex. selfie de face, tenue noire">${tagChips("mc-description")}<p class="hint">${esc(DESC_HINT)}</p></div>
      <div class="field"><label for="mc-caption">Légende (facultative)</label><input id="mc-caption" maxlength="300"></div></form>`,
    foot: `<button type="button" data-close>Annuler</button><button type="submit" form="mc-upload" class="btn-primary">${icon("upload")}Ajouter</button>` });
  bindTagChips(el);
  $("#mc-upload", el).addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = $("#mc-file", el).files?.[0]; if (!file) return;
    if (file.size > 5242880) return toast("5 Mo maximum", true);
    const form = new FormData();
    form.append("file", file); form.append("tier", $("#mc-tier", el).value);
    form.append("caption", $("#mc-caption", el).value.trim()); form.append("description", $("#mc-description", el).value.trim());
    await busy($('[form="mc-upload"]', el), async () => {
      try { await mediaCatalogCall(form); toast("Média ajouté"); close(); done(); } catch (err) { fail(err); }
    });
  });
}

async function editMedia(m, done) {
  if (!m) return;
  const { el, close } = drawer({ title: mediaName(m), sub: m.tier === "paid" ? "Photo payante" : "Photo gratuite",
    body: `<div class="stack">
      ${m.url ? `<img class="preview-img" src="${esc(m.url)}" alt="${esc(m.description || mediaName(m))}" style="max-width:none">` : `<div class="dropzone">Aperçu indisponible</div>`}
      <div class="row">${m.tier === "paid" ? badge("Payant", "info") : badge("Gratuit", "ok")}${badge(m.active ? "Actif" : "Inactif", m.active ? "ok" : "", true)}<span class="small muted">Ajouté le ${esc(fmtDate(m.created_at, false))}</span></div>
      <label class="switch"><input type="checkbox" id="md-active" ${m.active ? "checked" : ""}><span class="track"></span>Disponible pour l'IA</label>
      <form id="md-desc-form"><div class="field"><label for="md-desc">Description interne (jamais envoyée)</label>
        <textarea id="md-desc" maxlength="300" rows="3" placeholder="ex. selfie de face">${esc(m.description || "")}</textarea>${tagChips("md-desc")}<p class="hint">${esc(DESC_HINT)}</p></div>
        <button type="submit" class="btn-primary btn-sm">Enregistrer la description</button></form>
      ${m.caption ? `<dl class="kv"><dt>Légende</dt><dd>${esc(m.caption)}</dd></dl>` : ""}
      <div><h3 style="margin-bottom:8px">Historique d'envoi</h3><div id="md-history">${loadingState()}</div></div>
      <div><h3 style="margin-bottom:8px">Offres liées</h3><div id="md-offers">${loadingState()}</div></div>
    </div>`,
    foot: `<button type="button" class="btn-danger" id="md-delete">${icon("trash")}Retirer du catalogue</button><button type="button" data-close>Fermer</button>` });
  let changed = false;
  bindTagChips(el);
  el.addEventListener("close", () => { if (changed) done(); });
  $("#md-active", el).addEventListener("change", async (e) => {
    const cb = e.target;
    try { await q(sb.from("media_items").update({ active: cb.checked }).eq("id", Number(m.id))); m.active = cb.checked; changed = true; toast(cb.checked ? "Média activé" : "Média désactivé"); }
    catch (err) { fail(err); cb.checked = !cb.checked; }
  });
  $("#md-desc-form", el).addEventListener("submit", async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try { const r = await mediaCatalogCall({ action: "describe", id: Number(m.id), description: $("#md-desc", el).value.trim() }); $("#md-desc", el).value = r.description || ""; m.description = r.description; changed = true; toast("Description enregistrée"); }
      catch (err) { fail(err); }
    });
  });
  $("#md-delete", el).addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Retirer ce média du catalogue ?", message: "L'IA ne pourra plus l'envoyer. L'historique d'envoi est conservé.", confirmLabel: "Retirer", danger: true }))) return;
    try { await mediaCatalogCall({ action: "delete", id: Number(m.id) }); toast("Média retiré"); changed = true; close(); } catch (err) { fail(err); }
  });
  const [hist, links] = await Promise.all([
    q(sb.from("media_send_history").select("delivery_status,kind,telegram_message_id,sent_at,error,chats(title)").eq("media_ref", m.storage_path).order("sent_at", { ascending: false }).limit(50)).catch((e) => ({ error: e.message })),
    q(sb.from("star_offer_media").select("offer_id,star_offers(title,star_count,active)").eq("media_id", m.id)).catch(() => []),
  ]);
  if (!document.contains(el)) return;
  const ST = { sent: ["Envoyée (confirmée par Telegram)", "ok"], failed: ["Échec Telegram", "err"], unconfirmed: ["Non confirmée", "warn"] };
  $("#md-history", el).innerHTML = hist.error ? `<p class="muted">${esc(hist.error)}</p>` : hist.length
    ? `<ul class="list">${hist.map((h) => `<li><div class="grow"><div class="cell-title">${esc(h.chats?.title || "Contact")}</div><div class="cell-sub">${esc(fmtDate(h.sent_at))}${h.telegram_message_id ? ` · Telegram n° ${esc(String(h.telegram_message_id))}` : ""}${h.error ? ` · ${esc(h.error)}` : ""}</div></div>${badge(...(ST[h.delivery_status] || [h.delivery_status, ""]))}</li>`).join("")}</ul>`
    : `<p class="muted" style="margin:0">Jamais envoyée.</p>`;
  $("#md-offers", el).innerHTML = links.length
    ? `<ul class="list">${links.map((l) => `<li><span>${esc(l.star_offers?.title || "Offre")} · ${esc(String(l.star_offers?.star_count ?? "?"))} ⭐</span>${badge(l.star_offers?.active ? "Active" : "Inactive", l.star_offers?.active ? "ok" : "")}</li>`).join("")}</ul>`
    : `<p class="muted" style="margin:0">${m.tier === "paid" ? 'Aucune offre. <a href="#/app/offres/offres">Créer une offre</a>' : "Les photos gratuites ne sont liées à aucune offre."}</p>`;
}

// ---------- Photo d'aperçu (fichier séparé du coffre) ----------
async function previewTab(body) {
  body.innerHTML = loadingState();
  let config;
  try { config = await previewSalesCall("status"); }
  catch (e) { body.innerHTML = errorState("Module d'aperçu indisponible : " + e.message, "retry"); $("#retry").addEventListener("click", () => previewTab(body)); return; }
  const has = !!config.settings?.preview_image_path;
  body.innerHTML = `<div class="grid-2"><section class="panel"><div class="panel-head"><div><h2>Photo d'aperçu actuelle</h2><p>Image non explicite, dont tu possèdes les droits. Envoyée uniquement à la main, depuis la fiche d'un contact.</p></div>${badge(has ? "Disponible" : "À ajouter", has ? "ok" : "warn", true)}</div>
      <div id="pc-photo">${has ? loadingState() : emptyState("Aucune photo d'aperçu", "Ajoute une image pour pouvoir l'envoyer manuellement à un contact qui la demande.", "", "image")}</div></section>
    <section class="panel"><div class="panel-head"><div><h2>${has ? "Remplacer" : "Ajouter"} la photo</h2><p>JPG, PNG ou WebP, 5 Mo maximum.</p></div></div>
      <form id="pc-upload"><div class="field"><label for="pc-file">Fichier</label><input type="file" id="pc-file" accept="image/jpeg,image/png,image/webp" required></div>
        <button class="btn-primary" type="submit">${icon("upload")}${has ? "Remplacer" : "Ajouter"}</button></form>
      <p class="hint">Les photos du coffre privé ne sont jamais partagées directement : cet aperçu est un fichier séparé. Légende et parcours : <a href="#/app/automatisations">Automatisations</a>.</p></section></div>`;
  if (has) {
    try { const { url } = await previewSalesCall("preview_url"); $("#pc-photo").innerHTML = `<img class="preview-img" src="${esc(url)}" alt="Photo d'aperçu actuelle">`; }
    catch (_) { $("#pc-photo").innerHTML = `<p class="muted">Aperçu temporairement indisponible.</p>`; }
  }
  $("#pc-upload").addEventListener("submit", async (e) => {
    e.preventDefault();
    const file = $("#pc-file").files?.[0]; if (!file) return;
    if (file.size > 5242880) return toast("5 Mo maximum", true);
    const form = new FormData(); form.append("action", "upload_preview"); form.append("file", file);
    await busy(e.submitter, async () => {
      try { await previewSalesCall("upload_preview", form); toast("Photo d'aperçu enregistrée"); previewTab(body); } catch (err) { fail(err); }
    });
  });
}

// ---------- Coffre privé : dossiers, noms, aperçus masqués ----------
// Les fichiers et le PIN restent sur Supabase ; aucune image n'est chargée avant de saisir le PIN.
let photoVaultPin = null;
let photoVaultOwner = null;
export function resetVault() { photoVaultPin = null; photoVaultOwner = null; }
async function photoVaultRequest(action, pin = null, fields = {}, file = null) {
  let body;
  if (file) {
    body = new FormData();
    body.append("action", action); body.append("pin", pin);
    for (const [key, value] of Object.entries(fields)) body.append(key, value ?? "");
    body.append("file", file, file.name);
  } else body = { action, ...(pin !== null ? { pin } : {}), ...fields };
  const { data, error } = await sb.functions.invoke("photo-vault", { body });
  if (error) {
    let message = error.message;
    try { const detail = await error.context?.json(); if (detail?.error) message = detail.error; } catch (_) { /* noop */ }
    throw new Error(message || "Galerie indisponible");
  }
  if (data?.error) throw new Error(data.error);
  return data;
}
async function vaultTab(body) {
  const uid = state.session?.user?.id;
  if (photoVaultOwner !== uid) { photoVaultOwner = uid; photoVaultPin = null; }
  let currentFolder = null, configured = false;
  body.innerHTML = `<section class="panel"><div id="vault-content">${loadingState("Chargement de la galerie…")}</div></section>`;
  const area = $("#vault-content");
  try { configured = !!(await photoVaultRequest("status")).configured; }
  catch (err) { area.innerHTML = errorState("La galerie n'est pas disponible : " + err.message); return; }
  function gate() {
    currentFolder = null;
    if (!configured) {
      area.innerHTML = `<div class="vault-gate"><div class="vault-lock-icon" aria-hidden="true">🔐</div><h2>Créer ton code privé</h2>
        <p class="muted">Choisis 4 chiffres différents des codes trop évidents. Le code est obligatoire pour accéder aux photos et dossiers.</p>
        <form id="vault-setup" class="vault-form"><label>Code à 4 chiffres<input id="vault-pin-new" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
          <label>Confirmer le code<input id="vault-pin-confirm" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="new-password" required></label>
          <button class="btn-primary" type="submit">Protéger ma galerie</button></form></div>`;
      $("#vault-setup").addEventListener("submit", async (e) => {
        e.preventDefault(); const pin = $("#vault-pin-new").value;
        if (pin !== $("#vault-pin-confirm").value) return toast("Les codes ne correspondent pas", true);
        await busy(e.submitter, async () => { try { await photoVaultRequest("setup", pin); photoVaultPin = pin; configured = true; await gallery(); } catch (err) { fail(err); } });
      });
    } else {
      area.innerHTML = `<div class="vault-gate"><div class="vault-lock-icon" aria-hidden="true">🔒</div><h2>Galerie verrouillée</h2>
        <p class="muted">Tes photos et tes dossiers sont cachés. Saisis ton code pour y accéder.<br>Après 5 erreurs, le code est bloqué pendant 15 minutes.</p>
        <form id="vault-unlock" class="vault-form"><label>Code à 4 chiffres<input id="vault-pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label>
          <button class="btn-primary" type="submit">Déverrouiller</button></form></div>`;
      $("#vault-pin").focus();
      $("#vault-unlock").addEventListener("submit", async (e) => {
        e.preventDefault(); const pin = $("#vault-pin").value;
        await busy(e.submitter, async () => { try { await photoVaultRequest("unlock", pin); photoVaultPin = pin; await gallery(); } catch (err) { photoVaultPin = null; fail(err); } });
      });
    }
  }
  const pathLabel = (folder, all) => {
    const names = [], seen = new Set(); let x = folder;
    for (let n = 0; x && n < 12; n++) { if (seen.has(x.id)) break; seen.add(x.id); names.unshift(x.name); x = all.find((z) => z.id === x.parent_id); }
    return names.join(" / ");
  };
  async function gallery() {
    let result;
    try { result = await photoVaultRequest("list", photoVaultPin, { folder_id: currentFolder }); }
    catch (err) { photoVaultPin = null; gate(); fail(err); return; }
    const items = result.items ?? [], folders = result.folders ?? [], all = result.all_folders ?? [];
    const chain = [], used = new Set(); let f = all.find((x) => x.id === currentFolder);
    for (let i = 0; f && i < 12; i++) { if (used.has(f.id)) break; used.add(f.id); chain.unshift(f); f = all.find((x) => x.id === f.parent_id); }
    const foldersSelect = `<option value="">Racine</option>${all.map((x) => `<option value="${esc(x.id)}">${esc(pathLabel(x, all))}</option>`).join("")}`;
    area.innerHTML = `<div class="vault-topbar"><div><h2>Ma galerie privée</h2><p class="muted">Photos masquées par défaut · ${items.length} photo(s) dans ce dossier</p></div>
        <div class="vault-top-actions"><button type="button" class="btn-sm" id="vault-new-folder">${icon("plus")}Nouveau dossier</button>
        <button type="button" class="btn-sm" id="vault-lock">${icon("lock")}Verrouiller</button></div></div>
      <nav class="vault-breadcrumbs" aria-label="Emplacement"><button type="button" data-folder="">Mes fichiers</button>
        ${chain.map((c) => `<span aria-hidden="true">›</span><button type="button" data-folder="${esc(c.id)}">${esc(c.name)}</button>`).join("")}</nav>
      <div class="vault-search-wrap">${searchInput("vault-search", "Nom d'une photo ou d'un dossier…", "Rechercher dans ce dossier")}</div>
      ${folders.length ? `<div class="vault-section-title">Dossiers <span>${folders.length}</span></div><div class="vault-folders">
        ${folders.map((x) => `<div class="vault-folder" data-search="${esc(x.name.toLocaleLowerCase("fr"))}">
          <button type="button" class="vault-folder-open" data-id="${esc(x.id)}"><span class="vault-folder-icon" aria-hidden="true">📁</span><span class="vault-folder-name">${esc(x.name)}</span></button>
          <div class="vault-folder-actions"><button type="button" class="btn-sm vault-folder-rename" data-id="${esc(x.id)}">Renommer</button>
          <button type="button" class="btn-sm btn-danger vault-folder-delete" data-id="${esc(x.id)}">Supprimer</button></div></div>`).join("")}</div>` : ""}
      <form id="vault-upload" class="vault-upload"><div class="vault-upload-title"><strong>Ajouter une photo</strong><small>JPG, PNG, WebP · 5 Mo max</small></div>
        <label>Fichier<input type="file" id="vault-file" accept="image/jpeg,image/png,image/webp" required></label>
        <label>Nom de la photo<input type="text" id="vault-photo-name" maxlength="120" placeholder="Ex. Portrait soirée" required></label>
        <button class="btn-primary" type="submit">Importer</button></form>
      <div class="vault-section-title">Photos <span>${items.length}</span></div>
      <div class="vault-gallery">${items.length ? items.map((item) => `
        <article class="vault-item vault-photo" data-search="${esc(String(item.name).toLocaleLowerCase("fr"))}">
          <div class="vault-image-wrap">${item.signed_url ? `<img class="vault-thumbnail" src="${esc(item.signed_url)}" loading="lazy" alt="Aperçu masqué de ${esc(item.name)}"><div class="vault-blur-overlay"><span>Aperçu masqué</span></div>` : `<div class="vault-missing">Aperçu indisponible</div>`}</div>
          <div class="vault-item-body"><strong title="${esc(item.name)}">${esc(item.name)}</strong>
            <div class="vault-item-buttons"><button type="button" class="btn-sm vault-reveal" aria-pressed="false" ${item.signed_url ? "" : "disabled"}>${icon("eye")}Afficher</button>
              ${item.signed_url ? `<a href="${esc(item.signed_url)}" target="_blank" rel="noopener noreferrer" class="vault-zoom" hidden>Agrandir</a>` : ""}
              <button type="button" class="btn-sm vault-item-rename" data-id="${esc(item.id)}">Renommer</button>
              <button type="button" class="btn-sm btn-danger vault-item-delete" data-id="${esc(item.id)}">Supprimer</button></div>
            <label class="vault-move-label">Déplacer vers<select class="vault-move" data-id="${esc(item.id)}">${foldersSelect}</select></label></div>
        </article>`).join("") : `<p class="muted vault-no-items">Aucune photo ici. Importe une image ou ouvre un dossier.</p>`}</div>
      <p class="small muted vault-footnote">Tes fichiers restent privés. Déverrouiller donne accès à des liens temporaires ; le flou est une protection visuelle, pas un chiffrement.</p>`;
    $("#vault-lock").addEventListener("click", () => { photoVaultPin = null; gate(); });
    $$(".vault-breadcrumbs button", area).forEach((btn) => btn.addEventListener("click", () => { currentFolder = btn.dataset.folder || null; gallery(); }));
    $$(".vault-folder-open", area).forEach((btn) => btn.addEventListener("click", () => { currentFolder = btn.dataset.id; gallery(); }));
    $("#vault-search").addEventListener("input", (e) => {
      const term = e.target.value.trim().toLocaleLowerCase("fr");
      $$(".vault-folder, .vault-photo", area).forEach((card) => { card.hidden = !!term && !card.dataset.search.includes(term); });
    });
    $("#vault-new-folder").addEventListener("click", async () => {
      const name = await promptDialog({ title: "Nouveau dossier", label: "Nom du dossier", maxlength: 80, confirmLabel: "Créer" }); if (name === null) return;
      if (!name.trim() || name.trim().length > 80) return toast("Nom entre 1 et 80 caractères", true);
      try { await photoVaultRequest("create_folder", photoVaultPin, { name: name.trim(), parent_id: currentFolder }); toast("Dossier créé"); await gallery(); } catch (err) { fail(err); }
    });
    $$(".vault-folder-rename", area).forEach((btn) => btn.addEventListener("click", async () => {
      const folder = all.find((x) => x.id === btn.dataset.id); if (!folder) return;
      const name = await promptDialog({ title: "Renommer le dossier", label: "Nouveau nom", value: folder.name, maxlength: 80 }); if (name === null) return;
      if (!name.trim() || name.trim().length > 80) return toast("Nom entre 1 et 80 caractères", true);
      try { await photoVaultRequest("rename_folder", photoVaultPin, { id: folder.id, name: name.trim() }); toast("Dossier renommé"); await gallery(); } catch (err) { fail(err); }
    }));
    $$(".vault-folder-delete", area).forEach((btn) => btn.addEventListener("click", async () => {
      if (!(await confirmDialog({ title: "Supprimer ce dossier ?", message: "Le dossier doit être vide.", confirmLabel: "Supprimer", danger: true }))) return;
      try { await photoVaultRequest("delete_folder", photoVaultPin, { id: btn.dataset.id }); toast("Dossier supprimé"); await gallery(); } catch (err) { fail(err); }
    }));
    $("#vault-file").addEventListener("change", () => {
      const file = $("#vault-file").files?.[0]; if (!file) return;
      if (!$("#vault-photo-name").value.trim()) $("#vault-photo-name").value = file.name.replace(/\.[^.]+$/, "").slice(0, 120) || "Photo";
    });
    $("#vault-upload").addEventListener("submit", async (e) => {
      e.preventDefault(); const file = $("#vault-file").files?.[0], name = $("#vault-photo-name").value.trim();
      if (!file) return; if (file.size > 5 * 1024 * 1024) return toast("Photo supérieure à 5 Mo", true);
      if (!name || name.length > 120) return toast("Nom entre 1 et 120 caractères", true);
      await busy(e.submitter, async () => { try { await photoVaultRequest("upload", photoVaultPin, { name, folder_id: currentFolder }, file); toast("Photo importée"); await gallery(); } catch (err) { fail(err); } });
    });
    $$(".vault-reveal", area).forEach((btn) => btn.addEventListener("click", () => {
      const card = btn.closest(".vault-photo"); const revealed = card.classList.toggle("vault-revealed");
      btn.innerHTML = `${icon("eye")}${revealed ? "Masquer" : "Afficher"}`; btn.setAttribute("aria-pressed", String(revealed));
      const zoom = card.querySelector(".vault-zoom"); if (zoom) zoom.hidden = !revealed;
    }));
    $$(".vault-item-rename", area).forEach((btn) => btn.addEventListener("click", async () => {
      const item = items.find((x) => x.id === btn.dataset.id); if (!item) return;
      const name = await promptDialog({ title: "Renommer la photo", label: "Nouveau nom", value: item.name, maxlength: 120 }); if (name === null) return;
      if (!name.trim() || name.trim().length > 120) return toast("Nom entre 1 et 120 caractères", true);
      try { await photoVaultRequest("rename_item", photoVaultPin, { id: item.id, name: name.trim() }); toast("Photo renommée"); await gallery(); } catch (err) { fail(err); }
    }));
    $$(".vault-move", area).forEach((select) => {
      const item = items.find((x) => x.id === select.dataset.id); select.value = item?.folder_id ?? "";
      select.addEventListener("change", async () => {
        select.disabled = true;
        try { await photoVaultRequest("move_item", photoVaultPin, { id: select.dataset.id, folder_id: select.value || null }); toast("Photo déplacée"); await gallery(); } catch (err) { fail(err); select.disabled = false; }
      });
    });
    $$(".vault-item-delete", area).forEach((btn) => btn.addEventListener("click", async () => {
      if (!(await confirmDialog({ title: "Supprimer cette photo ?", message: "La suppression est définitive.", confirmLabel: "Supprimer", danger: true }))) return;
      await busy(btn, async () => { try { await photoVaultRequest("delete", photoVaultPin, { id: btn.dataset.id }); toast("Photo supprimée"); await gallery(); } catch (err) { fail(err); } });
    }));
  }
  if (photoVaultPin) await gallery(); else gate();
}

// ---------- Produits Stars : photos → offre → aperçu → publication ----------
// Parcours : ajouter les photos directement dans un produit, vérifier le nombre, voir le prix, prévisualiser, publier.
// La base refuse toute publication incomplète (trigger star_offers_guard) et retire de la vente une offre qui le devient.
const PRODUCT_COLS = "id,title,description,star_count,delivery,active,adult_only,required_media,star_offer_media(media_id,position)";
/** Même règle que la base (star_offer_problem) : affichée avant la publication. */
export function productProblem(o, mediaById) {
  if (o.adult_only) return "Contenu réservé aux adultes : jamais vendu en Telegram Stars";
  if (o.delivery !== "invoice_link") return "Livraison « média payant » non vérifiable : passe l'offre en « Photos livrées après paiement »";
  const links = o.star_offer_media || [];
  const ok = links.filter((l) => { const m = mediaById.get(l.media_id); return m && m.active && m.tier === "paid"; }).length;
  if (ok < o.required_media) return `Il manque ${o.required_media - ok} photo(s) : ${ok} sur ${o.required_media}`;
  if (links.length > o.required_media) return `Trop de photos : ${links.length} pour ${o.required_media}`;
  if (ok !== links.length) return "Une photo liée est inactive ou gratuite";
  return null;
}
function telegramPreview(o, photos, terms) {
  const lines = [`${o.title} — ${o.star_count} ⭐`, o.description, "Paiement en Telegram Stars via le bouton ci-dessous ; le contenu arrive ici dès que Telegram confirme le paiement."];
  if (terms) lines.push(String(terms).slice(0, 200));
  return `<div class="stack" style="gap:12px">
    <p class="small muted" style="margin:0">1. Ce que voit le client (aucune photo avant paiement) :</p>
    <div style="max-width:420px;background:var(--surface-2,#f4f6f9);border:1px solid var(--border);border-radius:14px;padding:12px 14px">
      <div style="white-space:pre-line;font-size:14px">${esc(lines.join("\n"))}</div>
      <div style="margin-top:10px;text-align:center;border:1px solid var(--border);border-radius:10px;padding:8px;font-weight:600">Payer ${esc(String(o.star_count))} ⭐</div></div>
    <p class="small muted" style="margin:0">2. Après la confirmation officielle de Telegram : ${esc(String(photos.length))} photo(s) envoyée(s) une à une dans la conversation, protégées contre le transfert, chacune une seule fois.</p>
    <div class="media-grid" style="grid-template-columns:repeat(auto-fill,minmax(80px,1fr));gap:6px">${photos.map((m) => m.url ? `<img src="${esc(m.url)}" alt="" style="width:100%;aspect-ratio:1;object-fit:cover;border-radius:8px">` : "").join("")}</div></div>`;
}
async function productsTab(body) {
  body.innerHTML = loadingState("Chargement des produits…");
  let offers, items;
  try {
    [offers, { items }] = await Promise.all([
      q(sb.from("star_offers").select(PRODUCT_COLS).eq("archived", false).order("star_count").order("id")),
      mediaCatalogCall({ action: "list" }),
    ]);
  } catch (e) { body.innerHTML = errorState("Produits indisponibles : " + e.message, "retry"); $("#retry").addEventListener("click", () => productsTab(body)); return; }
  items = items ?? [];
  const byId = new Map(items.map((m) => [m.id, m]));
  const s = state.settings || {};
  const admin = isAdmin();
  const card = (o) => {
    const links = [...(o.star_offer_media || [])].sort((a, b) => a.position - b.position);
    const photos = links.map((l) => byId.get(l.media_id)).filter(Boolean);
    const problem = productProblem(o, byId);
    const full = links.length >= o.required_media;
    const status = o.active ? badge("En vente", "ok", true) : problem ? badge("Incomplet", "warn", true) : badge("Prêt à publier", "info", true);
    return `<section class="panel" data-product="${o.id}">
      <div class="panel-head"><div><h2>${esc(o.title)} · ${esc(nf.format(o.star_count))} ⭐</h2><p>${esc(o.description)}</p></div>${status}</div>
      <div class="row" style="gap:10px;flex-wrap:wrap;margin-bottom:10px">
        ${badge(`${photos.length} / ${o.required_media} photo${o.required_media > 1 ? "s" : ""}`, full && !problem ? "ok" : "warn")}
        <span class="small muted">${o.required_media > 1 ? "Pack" : "Photo à l'unité"} · livrée après paiement confirmé par Telegram</span></div>
      ${problem && !o.active ? `<p class="small" style="color:var(--warn);margin:0 0 10px">${esc(problem)}</p>` : ""}
      <div class="media-grid" style="grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px;margin-bottom:12px">
        ${photos.map((m) => `<div class="media-card ${m.active ? "" : "inactive"}" style="position:relative">${m.url ? `<img src="${esc(m.url)}" alt="" style="width:100%;aspect-ratio:1;object-fit:cover">` : `<div class="dropzone">Aperçu indisponible</div>`}
          <button type="button" class="btn-sm" data-unlink="${o.id}:${m.id}" style="margin:6px" ${o.active ? "disabled title=\"Retire d'abord l'offre de la vente\"" : ""}>Retirer</button></div>`).join("")}
        ${Array.from({ length: Math.max(0, o.required_media - photos.length) }, () => `<div class="dropzone" style="aspect-ratio:1;display:grid;place-items:center;font-size:12px">Photo manquante</div>`).join("")}
      </div>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <label class="btn btn-sm ${full || o.active ? "disabled" : "btn-primary"}" ${full || o.active ? 'aria-disabled="true"' : ""}>${icon("upload")}Ajouter des photos
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple data-upload="${o.id}" hidden ${full || o.active ? "disabled" : ""}></label>
        <button type="button" class="btn-sm" data-preview="${o.id}">Prévisualiser</button>
        <button type="button" class="btn-sm" data-edit-product="${o.id}" ${o.active ? "disabled" : ""}>${icon("edit")}Prix et texte</button>
        ${o.active ? `<button type="button" class="btn-sm btn-danger" data-unpublish="${o.id}">Retirer de la vente</button>`
          : `<button type="button" class="btn-primary btn-sm" data-publish="${o.id}" ${problem ? `disabled title="${esc(problem)}"` : ""}>Publier</button>`}
      </div></section>`;
  };
  body.innerHTML = `${!s.stars_enabled ? alertBox("info", `Ventes Stars <strong>désactivées pour les clients</strong> : une offre publiée n'est proposée qu'au compte de test autorisé${s.stars_test_tg_user_id ? "" : " (aucun configuré)"}. L'ouverture à tous se fait dans <a href="#/app/offres/configuration">Offres › Configuration</a>.`) : alertBox("ok", "Ventes Stars ouvertes : une offre publiée peut être proposée à tout contact qui demande une photo, un pack ou un prix (jamais après un refus).")}
    <details class="advanced" style="margin:14px 0"><summary>Comment ça marche</summary><div class="adv-body small">
      <p>1. Ajoute les photos dans le produit (elles deviennent « payantes » et l'IA ne les envoie jamais gratuitement). 2. Vérifie le nombre. 3. Prévisualise. 4. Publie.</p>
      <p>Le client paie avec le bouton Telegram Stars ; Telegram confirme le paiement au bot, puis les photos partent une à une dans la conversation, chacune une seule fois. Une offre incomplète ne peut pas être publiée, et elle est retirée de la vente si une de ses photos est désactivée ou supprimée.</p>
      <p style="margin:0">Elyna se présente comme créatrice virtuelle assistée par une IA dans chaque offre. Les contenus réservés aux adultes ne sont jamais vendus en Stars ; aucune offre n'est faite à une personne dont la minorité est suspectée.</p></div></details>
    ${admin ? `<div class="form-actions start" style="margin-bottom:14px"><button type="button" class="btn-sm" id="new-product">${icon("plus")}Nouveau produit</button></div>` : ""}
    ${offers.length ? `<div class="stack">${offers.map(card).join("")}</div>` : emptyState("Aucun produit", "Crée un produit (photo à l'unité ou pack) puis ajoute ses photos.", "", "star")}`;
  const reload = () => productsTab(body);
  const find = (id) => offers.find((o) => String(o.id) === String(id));

  $$("[data-upload]", body).forEach((inp) => inp.addEventListener("change", async () => {
    const o = find(inp.dataset.upload);
    const files = [...(inp.files || [])];
    if (!files.length) return;
    const room = o.required_media - (o.star_offer_media || []).length;
    if (files.length > room) toast(`Seules ${room} photo(s) manquent : les ${room} premières sont ajoutées`, true);
    const bad = files.find((f) => f.size > 5242880 || !["image/jpeg", "image/png", "image/webp"].includes(f.type));
    if (bad) return toast(`« ${bad.name} » : JPG, PNG ou WebP de 5 Mo maximum`, true);
    let added = 0;
    for (const f of files.slice(0, room)) {
      const form = new FormData();
      form.append("file", f); form.append("tier", "paid"); form.append("offer_id", String(o.id)); form.append("description", o.title);
      try { const r = await mediaCatalogCall(form); if (r.warning) toast(r.warning, true); else added++; }
      catch (e) { fail(e); break; }
    }
    if (added) toast(`${added} photo(s) ajoutée(s) à « ${o.title} »`);
    reload();
  }));
  $$("[data-unlink]", body).forEach((b) => b.addEventListener("click", async () => {
    const [oid, mid] = b.dataset.unlink.split(":").map(Number);
    if (!(await confirmDialog({ title: "Retirer cette photo du produit ?", message: "Elle reste dans ta bibliothèque, en photo payante (l'IA ne l'envoie pas gratuitement).", confirmLabel: "Retirer" }))) return;
    try { await q(sb.from("star_offer_media").delete().eq("offer_id", oid).eq("media_id", mid)); toast("Photo retirée du produit"); reload(); } catch (e) { fail(e); }
  }));
  $$("[data-preview]", body).forEach((b) => b.addEventListener("click", () => {
    const o = find(b.dataset.preview);
    const photos = (o.star_offer_media || []).sort((x, y) => x.position - y.position).map((l) => byId.get(l.media_id)).filter(Boolean);
    modal({ title: `Aperçu Telegram · ${o.title}`, size: "lg", body: telegramPreview(o, photos, s.stars_terms_text), foot: `<button type="button" data-close>Fermer</button>` });
  }));
  $$("[data-publish]", body).forEach((b) => b.addEventListener("click", async () => {
    const o = find(b.dataset.publish);
    const photos = (o.star_offer_media || []).map((l) => byId.get(l.media_id)).filter(Boolean);
    const { el, close } = modal({ title: `Publier « ${o.title} » à ${o.star_count} ⭐ ?`, size: "lg",
      body: `${telegramPreview(o, photos, s.stars_terms_text)}<p class="hint">${s.stars_enabled ? "Les ventes sont ouvertes : l'offre pourra être proposée aux contacts qui la demandent." : "Ventes fermées aux clients : seul le compte de test autorisé pourra la recevoir."}</p>`,
      foot: `<button type="button" data-close>Annuler</button><button type="button" class="btn-primary" data-ok>Publier</button>` });
    $("[data-ok]", el).addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
      try { await q(sb.from("star_offers").update({ active: true, updated_at: new Date().toISOString() }).eq("id", o.id)); toast(`« ${o.title} » est publiée`); close(); reload(); }
      catch (e) { fail(e); } // la base refuse une offre incomplète, avec la raison
    }));
  }));
  $$("[data-unpublish]", body).forEach((b) => b.addEventListener("click", async (ev) => {
    const btn = ev.currentTarget;
    if (!(await confirmDialog({ title: "Retirer ce produit de la vente ?", message: "Les commandes déjà payées restent livrées normalement.", confirmLabel: "Retirer de la vente" }))) return;
    await busy(btn, async () => { try { await q(sb.from("star_offers").update({ active: false, updated_at: new Date().toISOString() }).eq("id", Number(b.dataset.unpublish))); toast("Produit retiré de la vente"); reload(); } catch (e) { fail(e); } });
  }));
  const productForm = (o) => {
    const { el, close } = modal({ title: o ? `Modifier « ${o.title} »` : "Nouveau produit Stars",
      body: `<form id="pf-form" class="form-grid">
        <div class="field"><label for="pf-title">Nom (32 caractères max)</label><input id="pf-title" maxlength="32" required value="${esc(o?.title || "")}"></div>
        <div class="field"><label for="pf-stars">Prix en Stars</label><input id="pf-stars" type="number" min="1" max="10000" required value="${o?.star_count ?? ""}"></div>
        <div class="field"><label for="pf-count">Nombre de photos</label><input id="pf-count" type="number" min="1" max="20" required value="${o?.required_media ?? 1}"></div>
        <div class="field wide"><label for="pf-desc">Description affichée avant l'achat (255 caractères max)</label><input id="pf-desc" maxlength="255" required value="${esc(o?.description || "")}"></div>
        <p class="hint wide">Livraison : photos envoyées dans la conversation après la confirmation officielle du paiement par Telegram. Décris honnêtement le contenu : aucune promesse que les photos ne tiennent pas.</p></form>`,
      foot: `<button type="button" data-close>Annuler</button><button type="submit" form="pf-form" class="btn-primary">${o ? "Enregistrer" : "Créer"}</button>` });
    $("#pf-form", el).addEventListener("submit", async (e) => {
      e.preventDefault();
      const fields = { title: $("#pf-title", el).value.trim(), description: $("#pf-desc", el).value.trim(), star_count: Number($("#pf-stars", el).value), required_media: Number($("#pf-count", el).value) };
      if (o && fields.required_media < (o.star_offer_media || []).length) return toast(`Retire d'abord des photos : ${(o.star_offer_media || []).length} déjà liées`, true);
      await busy(e.submitter, async () => {
        try {
          if (o) await q(sb.from("star_offers").update({ ...fields, updated_at: new Date().toISOString() }).eq("id", o.id));
          else await q(sb.from("star_offers").insert({ user_id: state.session.user.id, ...fields, delivery: "invoice_link", active: false, adult_only: false }));
          toast(o ? "Produit enregistré" : "Produit créé (non publié)"); close(); reload();
        } catch (err) { fail(err); }
      });
    });
  };
  $("#new-product")?.addEventListener("click", () => productForm(null));
  $$("[data-edit-product]", body).forEach((b) => b.addEventListener("click", () => productForm(find(b.dataset.editProduct))));
}
