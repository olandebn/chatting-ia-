// Relais IA V6 — composants d'interface réutilisables (sans dépendance).
// Tout le HTML produit échappe les données ; les fonctions renvoient des chaînes ou des éléments DOM.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// ---------- Icônes (traits simples, 24×24) ----------
const P = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z",
  chat: "M4 5h16v11H9l-5 4z",
  users: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7M22 19v-1a4 4 0 0 0-3-3.8M16 3.2a3.5 3.5 0 0 1 0 6.6",
  chart: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  image: "M4 4h16v16H4zM4 16l5-5 4 4 3-3 4 4M15.5 8.5h.01",
  tag: "M3 12V3h9l9 9-9 9zM7.5 7.5h.01",
  share: "M18 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6M6 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M18 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6M8.6 13.5l6.8 4M15.4 6.5l-6.8 4",
  cpu: "M6 6h12v12H6zM9 9h6v6H9zM9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4",
  user: "M20 21a8 8 0 0 0-16 0M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10",
  check: "M20 6 9 17l-5-5",
  checkCircle: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M8 12l3 3 5-6",
  zap: "M13 2 4 14h7l-1 8 9-12h-7z",
  plug: "M9 2v6M15 2v6M6 8h12v4a6 6 0 0 1-12 0zM12 18v4",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  shield: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10",
  book: "M4 19.5A2.5 2.5 0 0 1 6.5 17H20V2H6.5A2.5 2.5 0 0 0 4 4.5zM4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5",
  brain: "M9.5 2A2.5 2.5 0 0 0 7 4.5v.1A3 3 0 0 0 4 7.5a3 3 0 0 0 .5 1.7A3 3 0 0 0 3 12a3 3 0 0 0 2 2.8V16a3 3 0 0 0 3 3h1.5V2zM14.5 2A2.5 2.5 0 0 1 17 4.5v.1a3 3 0 0 1 3 2.9 3 3 0 0 1-.5 1.7A3 3 0 0 1 21 12a3 3 0 0 1-2 2.8V16a3 3 0 0 1-3 3h-1.5V2z",
  sparkle: "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6",
  search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16M21 21l-4.3-4.3",
  plus: "M12 5v14M5 12h14",
  x: "M18 6 6 18M6 6l12 12",
  menu: "M3 6h18M3 12h18M3 18h18",
  refresh: "M21 12a9 9 0 0 1-15.5 6.3L3 16M3 12a9 9 0 0 1 15.5-6.3L21 8M21 3v5h-5M3 21v-5h5",
  alert: "M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0",
  info: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 16v-4M12 8h.01",
  star: "M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z",
  lock: "M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  rows: "M3 5h18M3 12h18M3 19h18",
  upload: "M12 16V4M7 9l5-5 5 5M4 20h16",
  trash: "M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14",
  edit: "M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z",
  external: "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  pin: "M12 17v5M9 3h6l-1 6 3 3H7l3-3z",
  pause: "M8 5v14M16 5v14",
  play: "M6 4l14 8-14 8z",
  send: "M22 2 11 13M22 2l-7 20-4-9-9-4z",
  card: "M3 6h18v12H3zM3 10h18",
  arrowLeft: "M19 12H5M12 19l-7-7 7-7",
  panel: "M3 4h18v16H3zM15 4v16",
  clock: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 6v6l4 2",
  logout: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  eye: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
  robot: "M5 8h14v11H5zM12 4v4M9 13h.01M15 13h.01M2 13v2M22 13v2",
  hand: "M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 16 0v-3a2 2 0 0 0-4 0",
};
export function icon(name, cls = "") {
  const d = P[name] ?? P.info;
  return `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
}

// ---------- Mise en page ----------
/** En-tête de page : titre, sous-titre, actions (HTML déjà échappé par l'appelant). */
export function pageHeader(title, sub = "", actions = "") {
  return `<header class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p>${esc(sub)}</p>` : ""}</div>${actions ? `<div class="row">${actions}</div>` : ""}</header>`;
}
/** Onglets de navigation (liens d'ancre) : items = [[clé, libellé, compteur?]]. */
export function tabs(items, active, base, label = "Sections") {
  return `<nav class="tabs" aria-label="${esc(label)}">${items.map(([k, l, n]) =>
    `<a href="${base}/${k}" ${k === active ? 'aria-current="page"' : ""}>${esc(l)}${n ? ` <span class="count">${esc(String(n))}</span>` : ""}</a>`).join("")}</nav>`;
}
export function badge(text, tone = "", dot = false) {
  return `<span class="badge ${tone}">${dot ? '<span class="dot"></span>' : ""}${esc(text)}</span>`;
}
/** Carte de statistique. value est échappée ; href rend la carte cliquable. */
export function statCard({ label, value, sub = "", tone = "", href = "", ic = "" }) {
  const tag = href ? "a" : "div";
  return `<${tag} class="stat ${tone}" ${href ? `href="${href}"` : ""}><span class="label">${ic ? icon(ic) : ""}${esc(label)}</span>
    <span class="value">${esc(String(value ?? "—"))}</span>${sub ? `<span class="sub">${esc(sub)}</span>` : ""}</${tag}>`;
}
export function emptyState(title, text = "", action = "", ic = "info") {
  return `<div class="empty"><div class="empty-icon">${icon(ic)}</div><h3>${esc(title)}</h3>${text ? `<p>${esc(text)}</p>` : ""}${action}</div>`;
}
export function loadingState(text = "Chargement…") {
  return `<div class="loading" role="status"><span class="spinner" aria-hidden="true"></span>${esc(text)}</div>`;
}
export function errorState(message, retryId = "") {
  return `<div class="error-state" role="alert"><div class="empty-icon" style="margin:0 auto 8px">${icon("alert")}</div>
    <h3>Impossible de charger cette section</h3><p>${esc(message)}</p>${retryId ? `<button type="button" class="btn-sm" id="${retryId}">${icon("refresh")}Réessayer</button>` : ""}</div>`;
}
export function alertBox(tone, html, ic) {
  const i = ic || (tone === "err" ? "alert" : tone === "warn" ? "alert" : tone === "ok" ? "checkCircle" : "info");
  return `<div class="alert ${tone}" role="${tone === "err" ? "alert" : "status"}">${icon(i)}<div>${html}</div></div>`;
}
export function searchInput(id, placeholder, label) {
  return `<div class="search">${icon("search")}<label class="sr-only" for="${id}">${esc(label || placeholder)}</label>
    <input type="search" id="${id}" placeholder="${esc(placeholder)}" autocomplete="off"></div>`;
}
/** Contrôle segmenté (filtres exclusifs) : items = [[clé, libellé, compteur?]]. */
export function segmented(id, items, active, label) {
  return `<div class="segmented" id="${id}" role="group" aria-label="${esc(label)}">${items.map(([k, l, n]) =>
    `<button type="button" data-v="${esc(k)}" aria-pressed="${k === active}">${esc(l)}${n !== undefined && n !== null ? ` <span class="count">${esc(String(n))}</span>` : ""}</button>`).join("")}</div>`;
}
export function bindSegmented(el, onChange) {
  if (!el) return;
  $$("button", el).forEach((b) => b.addEventListener("click", () => {
    $$("button", el).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    onChange(b.dataset.v);
  }));
}
/**
 * Tableau de données. columns = [{ label, cls?, render(row) → HTML }], rows = tableau d'objets.
 * rowAttrs(row) permet d'ajouter des attributs (data-id, class="clickable"…).
 */
export function dataTable({ columns, rows, empty = "Aucune donnée.", rowAttrs = () => "", caption = "" }) {
  if (!rows.length) return emptyState(empty);
  return `<div class="table-wrap"><table>${caption ? `<caption class="sr-only">${esc(caption)}</caption>` : ""}
    <thead><tr>${columns.map((c) => `<th scope="col" class="${c.cls || ""}">${esc(c.label)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map((r) => `<tr ${rowAttrs(r)}>${columns.map((c) => `<td class="${c.cls || ""}">${c.render(r)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

// ---------- Toasts ----------
export function toast(msg, error = false) {
  const host = document.getElementById("toast");
  if (!host) return;
  const item = document.createElement("div");
  item.className = "toast-item" + (error ? " error" : "");
  item.setAttribute("role", error ? "alert" : "status");
  item.innerHTML = `${icon(error ? "alert" : "check")}<span>${esc(msg)}</span>`;
  host.append(item);
  while (host.children.length > 3) host.firstElementChild.remove();
  setTimeout(() => item.remove(), error ? 6000 : 3200);
}

// ---------- Modale, tiroir, confirmation ----------
// Basés sur <dialog> : focus piégé par le navigateur, Échap ferme, le focus revient à l'élément d'origine.
function openDialog(kind, { title, sub = "", body = "", foot = "", size = "", labelledBy } = {}) {
  const opener = document.activeElement;
  const d = document.createElement("dialog");
  d.className = `${kind} ${size}`;
  const tid = "dlg-" + Math.random().toString(36).slice(2, 8);
  d.setAttribute("aria-labelledby", labelledBy || tid);
  d.innerHTML = `<div class="dialog-inner"><div class="dialog-head"><div><h2 id="${tid}">${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ""}</div>
    <button type="button" class="btn-ghost btn-icon" data-close aria-label="Fermer">${icon("x")}</button></div>
    <div class="dialog-body">${body}</div>${foot ? `<div class="dialog-foot">${foot}</div>` : ""}</div>`;
  document.body.append(d);
  const close = () => { if (d.open) d.close(); };
  d.addEventListener("close", () => { d.remove(); if (opener && document.contains(opener)) opener.focus?.(); });
  d.addEventListener("click", (e) => { if (e.target === d) close(); });
  $$("[data-close]", d).forEach((b) => b.addEventListener("click", close));
  d.showModal();
  const first = d.querySelector(".dialog-body [autofocus], .dialog-body input:not([type=hidden]), .dialog-body select, .dialog-body textarea, .dialog-foot .btn-primary, .dialog-foot button");
  (first || d.querySelector("[data-close]"))?.focus();
  return { el: d, close };
}
export const modal = (o) => openDialog("modal", o);
export const drawer = (o) => openDialog("drawer", o);

/**
 * Confirmation accessible. Résout true/false. requireText impose une saisie exacte (ex. « SUPPRIMER »).
 */
export function confirmDialog({ title, message = "", confirmLabel = "Confirmer", danger = false, requireText = "" }) {
  return new Promise((resolve) => {
    let done = false;
    const body = `${message ? `<p style="white-space:pre-line">${esc(message)}</p>` : ""}${requireText ? `<div class="field"><label for="cf-text">Écris ${esc(requireText)} pour confirmer</label><input id="cf-text" autocomplete="off"></div>` : ""}`;
    const foot = `<button type="button" data-close>Annuler</button><button type="button" class="${danger ? "btn-danger-solid" : "btn-primary"}" data-ok ${requireText ? "disabled" : ""}>${esc(confirmLabel)}</button>`;
    const { el, close } = modal({ title, body, foot });
    const ok = $("[data-ok]", el);
    if (requireText) $("#cf-text", el).addEventListener("input", (e) => { ok.disabled = e.target.value.trim() !== requireText; });
    ok.addEventListener("click", () => { done = true; close(); resolve(true); });
    el.addEventListener("close", () => { if (!done) resolve(false); });
    if (!requireText) ok.focus();
  });
}
/** Saisie d'un texte court dans une modale. Résout la valeur ou null. */
export function promptDialog({ title, label, value = "", maxlength = 120, confirmLabel = "Enregistrer" }) {
  return new Promise((resolve) => {
    let done = false;
    const { el, close } = modal({ title,
      body: `<form id="pd-form"><div class="field"><label for="pd-input">${esc(label)}</label><input id="pd-input" maxlength="${maxlength}" value="${esc(value)}" autocomplete="off" required></div></form>`,
      foot: `<button type="button" data-close>Annuler</button><button type="submit" form="pd-form" class="btn-primary">${esc(confirmLabel)}</button>` });
    const input = $("#pd-input", el); input.select();
    $("#pd-form", el).addEventListener("submit", (e) => { e.preventDefault(); done = true; const v = input.value; close(); resolve(v); });
    el.addEventListener("close", () => { if (!done) resolve(null); });
  });
}

// ---------- Formats ----------
const nfFr = new Intl.NumberFormat("fr-FR");
export const nf = { format: (n) => nfFr.format(Number(n) || 0) };
export function fmtDate(iso, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  const today = new Date();
  if (withTime && d.toDateString() === today.toDateString())
    return d.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
  return d.toLocaleString("fr-FR", withTime
    ? { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }
    : { day: "numeric", month: "long", year: "numeric" });
}
export function initials(name) {
  return String(name ?? "?").trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
}
const AV = ["#283a61", "#3f6b5b", "#8a5a2b", "#5b4b8a", "#2f6f7e", "#8a3f5f", "#475569"];
export function avColor(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return AV[Math.abs(h) % AV.length]; }
export function avatar(name, lg = false) {
  return `<span class="avatar ${lg ? "lg" : ""}" style="background:${avColor(name)}" aria-hidden="true">${esc(initials(name))}</span>`;
}
/** Désactive un bouton pendant une action asynchrone et le réactive ensuite. */
export async function busy(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } finally { if (btn && document.contains(btn)) btn.disabled = false; }
}
