// Conversations (3 colonnes) et Contacts (CRM).
// Règle : un média n'est présenté « envoyé » que si Telegram l'a confirmé (statut serveur + n° de message Telegram).
import { sb, state, q, api, fail, previewSalesCall, mediaCatalogCall, MODES, MODE_KEYS, CONTACT_STATUSES, ORDER_STATUSES, ORDER_TONES, PAID_STATUSES, chatStatus, isAdmin, money, OWNER_CATEGORIES } from "../core.js";
import { $, $$, esc, icon, toast, nf, fmtDate, pageHeader, emptyState, loadingState, alertBox, badge, avatar, searchInput, segmented, bindSegmented, confirmDialog, dataTable, busy, promptDialog } from "../ui.js";
import { openManualStarsOffer } from "./stars_manual.js";
import { manualOfferBlocked, orderTimeline } from "./stars_manual_logic.js";
import { relanceCategory, RELANCE_TEXT, SIGNALS } from "./relance_logic.js";

// ---------- CRM : fiches, achats suivis, rôles ----------
// Les montants saisis à la main ne sont JAMAIS présentés comme des paiements vérifiés.
let crmState = null;
const CRM_LABELS = { none: "Nouveau", bronze: "Bronze", silver: "Argent", gold: "Or", vip: "VIP" };
const crmSafeCents = (value) => {
  const n = Number(String(value ?? "").trim().replace(",", "."));
  if (!Number.isFinite(n) || n <= 0 || n > 100000) throw new Error("Montant invalide");
  return Math.round(n * 100);
};
function crmAccountFor(chatId) {
  return crmState?.byChat?.get(String(chatId)) ?? { verified: 0, manual: 0, verifiedCount: 0, manualCount: 0, profile: {}, sales: [], realPayments: [] };
}
const crmThresholds = () => crmState?.thresholds ?? { silver_cents: 5000, gold_cents: 15000, vip_cents: 30000 };
function crmRole(c) {
  const v = crmAccountFor(c.id), total = v.verified + v.manual, t = crmThresholds();
  const automatic = total >= t.vip_cents ? "vip" : total >= t.gold_cents ? "gold" : total >= t.silver_cents ? "silver" : total >= 100 ? "bronze" : "none";
  const role = CRM_LABELS[v.profile.role_override] ? v.profile.role_override : automatic;
  return { role, automatic, overridden: role !== automatic };
}
async function crmLoad(chats) {
  const uid = state.session?.user?.id;
  if (!uid) throw new Error("Session requise pour les fiches contacts");
  const [manual, profiles, thresholds, payments] = await Promise.all([
    q(sb.from("crm_manual_sales").select("id,chat_id,amount_cents,note,created_at").order("created_at", { ascending: false }).limit(2000)),
    q(sb.from("crm_contact_profiles").select("chat_id,nickname,notes,tags,role_override").limit(2000)),
    q(sb.from("crm_tier_settings").select("silver_cents,gold_cents,vip_cents").maybeSingle()),
    q(sb.from("payments").select("id,chat_id,amount,currency,provider,confirmed_at").eq("status", "confirmed").eq("currency", "EUR").in("provider", ["dropp", "dropp.fans"]).limit(2000)),
  ]);
  const byChat = new Map();
  for (const c of chats) byChat.set(String(c.id), { verified: 0, manual: 0, verifiedCount: 0, manualCount: 0, profile: {}, sales: [], realPayments: [] });
  for (const p of profiles ?? []) { const v = byChat.get(String(p.chat_id)); if (v) v.profile = p; }
  for (const x of manual ?? []) { const v = byChat.get(String(x.chat_id)); if (v) { v.manual += Number(x.amount_cents) || 0; v.manualCount++; v.sales.push(x); } }
  for (const x of payments ?? []) { const v = byChat.get(String(x.chat_id)); if (v) { v.verified += Math.round(Number(x.amount) * 100) || 0; v.verifiedCount++; v.realPayments.push(x); } }
  crmState = { uid, byChat, thresholds: thresholds ?? { silver_cents: 5000, gold_cents: 15000, vip_cents: 30000 } };
  return crmState;
}
const roleBadge = (c) => { const r = crmRole(c); return `<span class="crm-role crm-role-${r.role}">${CRM_LABELS[r.role]}${r.overridden ? " (manuel)" : ""}</span>`; };
const statusTag = (st) => { const [l, t] = CONTACT_STATUSES[st] || CONTACT_STATUSES.ACTIVE; return badge(l, t); };

// ---------- Lignes techniques (actions) ----------
const V4_CONTEXTS = { normal: "conversation", flirt: "flirt", media_request: "demande de média", commercial_interest: "intérêt commercial",
  refusal: "refus", payment: "paiement", after_sale: "après-vente", distress: "situation sensible", end: "fin de conversation" };
function sysLabel(a) {
  const media = a.action === "SEND_FREE_PHOTO" ? "Photo" : a.action === "SEND_FREE_VIDEO" ? "Vidéo" : a.action === "SEND_PAID_MEDIA" ? "Média payant" : null;
  if (media && a.status === "executed") return a.telegram_message_id ? ["ok", `${media} envoyée`, "image"] : ["warn", `${media} : envoi sans référence Telegram, à vérifier`, "alert"];
  if (media && a.status === "failed") return ["err", /indisponible/i.test(a.error || "") ? "Photo indisponible" : "Envoi Telegram échoué", "alert"];
  if (media && a.status === "unconfirmed") return ["err", "Envoi Telegram non confirmé : vérifier la conversation", "alert"];
  if (media && a.status === "reserved") return ["warn", `${media} en cours d'envoi (non confirmé)`, "clock"];
  if (a.status === "proposed") return ["info", `Action proposée (brouillon) : ${a.action}`, "edit"];
  if (a.action === "SEND_TEXT" && a.status === "refused") return ["warn", "Réponse bloquée par le contrôle de vérité", "shield"];
  if (a.status === "refused") return ["warn", "Action refusée", "shield"];
  if (a.action === "HANDOFF_TO_HUMAN") return ["err", "Intervention humaine nécessaire", "hand"];
  if (a.action === "CHECK_PAYMENT_STATUS") return a.detail?.confirmed ? ["ok", "Paiement confirmé", "card"] : ["warn", "Paiement non confirmé", "card"];
  if (a.action === "PRESENT_OFFER" || a.action === "PRESENT_STARS_OFFER") return a.status === "executed" ? ["ok", "Offre envoyée", "star"] : ["info", "Offre non présentée", "star"];
  if (a.action === "DELIVER_STARS_ORDER") return a.status === "executed" ? ["ok", "Commande livrée", "star"] : ["err", "Livraison de commande en échec", "alert"];
  if (a.action === "CREATE_PAYMENT_LINK") return ["info", "Lien de paiement suivi créé", "external"];
  if (a.action === "RECORD_REFUSAL") return ["info", "Refus enregistré : plus de relance", "info"];
  return null; // les réponses texte envoyées sont déjà visibles comme messages
}
function sysLineHtml(a) {
  const [tone, label, ic] = sysLabel(a);
  const bits = [a.context ? `contexte : ${V4_CONTEXTS[a.context] || a.context}` : "", a.intent ? `intention : ${a.intent}` : "",
    a.media_ref ? `média : ${String(a.media_ref).split("/").pop()}` : "", a.telegram_message_id ? `Telegram n° ${a.telegram_message_id}` : "",
    a.detail?.reason ? String(a.detail.reason) : "", a.error && a.status !== "executed" ? String(a.error) : ""].filter(Boolean);
  return `<div class="sysline sys-${tone}" role="note">${icon(ic)}<strong>${esc(label)}</strong>${bits.length ? `<span>· ${esc(bits.join(" · "))}</span>` : ""}<span class="meta">· ${fmtDate(a.created_at)}</span></div>`;
}
function threadHtml(msgs, actions, title) {
  const items = [...msgs.map((m) => ({ ...m, t: m.created_at })), ...actions.filter((a) => sysLabel(a)).map((a) => ({ ...a, sys: true, t: a.created_at }))]
    .sort((x, y) => String(x.t).localeCompare(String(y.t)));
  if (!items.length) return `<div class="empty">${icon("chat")}<p>Aucun message conservé pour cette discussion.</p></div>`;
  let day = "";
  return items.map((m) => {
    const d = new Date(m.t).toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" });
    const sep = d !== day ? `<div class="day">${esc(d)}</div>` : "";
    day = d;
    if (m.sys) return sep + sysLineHtml(m);
    const who = m.role === "ai" ? `<span class="who-tag">${icon("robot")} Assistant IA</span>` : m.role === "owner" ? `<span class="who-tag">${icon("user")} Toi</span>` : esc(title);
    return `${sep}<div class="bubble ${m.role === "contact" ? "in" : m.role}">${esc(m.text)}<div class="meta">${who}<span>· ${new Date(m.t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span></div></div>`;
  }).join("");
}

// ---------- Page Conversations ----------
const FILTERS = [["toutes", "Toutes"], ["non-lues", "Non lues"], ["a-relancer", "À relancer"], ["a-lire", "À lire d'abord"], ["intervention", "Intervention"], ["erreurs", "Erreurs"], ["offres", "Ont demandé une offre"], ["pas-paye", "Pas payé"], ["a-examiner", "À examiner"]];
const OFFER_STATUSES = ["INTERESTED", "OFFER_SENT", "OFFER_DECLINED", "CUSTOMER"];

/** Dernier message reçu / envoyé et repérages par contact. En cas d'échec : null, donc personne n'est proposé à la relance. */
async function loadRelance() {
  const lastOf = (incoming) => {
    const p = sb.from("chats").select("id,messages!inner(created_at)").order("last_message_at", { ascending: false, nullsFirst: false }).limit(200);
    return q((incoming ? p.eq("messages.role", "contact") : p.neq("messages.role", "contact"))
      .order("created_at", { referencedTable: "messages", ascending: false }).limit(1, { referencedTable: "messages" }));
  };
  const keys = Object.keys(SIGNALS);
  try {
    const [ins, outs, ...hits] = await Promise.all([lastOf(true), lastOf(false),
      ...keys.map((k) => q(sb.from("messages").select("chat_id").eq("role", "contact").filter("text", "imatch", SIGNALS[k]).order("created_at", { ascending: false }).limit(1000)))]);
    const dates = (rows) => new Map(rows.map((r) => [String(r.id), r.messages?.[0]?.created_at ?? null]));
    const lastIn = dates(ins), lastOut = dates(outs), signals = new Map();
    hits.forEach((rows, i) => rows.forEach((r) => { const id = String(r.chat_id); if (!signals.has(id)) signals.set(id, new Set()); signals.get(id).add(keys[i]); }));
    return (id) => ({ lastIn: lastIn.get(id), lastOut: lastOut.get(id), signals: signals.get(id) });
  } catch (e) { console.error("relance", e); return null; }
}

export async function viewConversations(main, tab) {
  main.className = "main flush";
  main.innerHTML = loadingState("Chargement des discussions…");
  const since7 = new Date(Date.now() - 7 * 864e5).toISOString();
  const [chats, actErr, repErr, orderChats, relanceInfo] = await Promise.all([
    q(sb.from("chats").select("*").order("pinned", { ascending: false }).order("last_message_at", { ascending: false, nullsFirst: false }).limit(200)),
    q(sb.from("conversation_actions").select("chat_id").in("status", ["failed", "unconfirmed"]).gte("created_at", since7).limit(1000)).catch(() => []),
    q(sb.from("replies").select("chat_id").in("status", ["failed", "unconfirmed"]).gte("created_at", since7).limit(1000)).catch(() => []),
    q(sb.from("star_orders").select("chat_id,status,star_count,created_at,star_offers(title)").order("created_at", { ascending: false }).limit(1000))
      .catch(() => q(sb.from("star_orders").select("chat_id,status,star_count,created_at").order("created_at", { ascending: false }).limit(1000))).catch(() => []),
    loadRelance(),
  ]);
  // Dernière offre présentée et paiement confirmé par Telegram, par contact (pour la catégorie « Pas payé »).
  const lastOrder = new Map(), paidSet = new Set();
  for (const o of orderChats) {
    if (!lastOrder.has(String(o.chat_id))) lastOrder.set(String(o.chat_id), o);
    if (PAID_STATUSES.includes(o.status)) paidSet.add(String(o.chat_id));
  }
  await crmLoad(chats);
  const errSet = new Set([...actErr, ...repErr].map((x) => String(x.chat_id)));
  const offerSet = new Set(orderChats.map((x) => String(x.chat_id)));
  const relance = new Map(chats.map((c) => {
    const id = String(c.id);
    return [id, relanceCategory(c, relanceInfo && { ...relanceInfo(id), offered: offerSet.has(id), paid: paidSet.has(id) })];
  }));
  const flags = (c) => ({
    relance: relance.get(String(c.id)).group === "relancer", read: relance.get(String(c.id)).group === "lire",
    unread: (c.unread ?? 0) > 0, handoff: !!c.handoff_open, error: errSet.has(String(c.id)),
    offer: offerSet.has(String(c.id)) || OFFER_STATUSES.includes(c.contact_status),
    notPaid: c.contact_status === "NOT_PAID",
    review: !!c.ai_suspended && c.ai_suspended_source === "budget",
  });
  const match = { toutes: () => true, "non-lues": (f) => f.unread, "a-relancer": (f) => f.relance, "a-lire": (f) => f.read, intervention: (f) => f.handoff, erreurs: (f) => f.error, offres: (f) => f.offer, "pas-paye": (f) => f.notPaid, "a-examiner": (f) => f.review };
  let filter = FILTERS.some(([k]) => k === tab) ? tab : "toutes";
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, chats.filter((c) => match[k](flags(c))).length]));
  let cardOpen = window.matchMedia("(min-width: 1281px)").matches;

  main.innerHTML = `<div class="convo-shell ${cardOpen ? "" : "no-card"}" id="shell">
    <section class="convo-col list-col" aria-label="Liste des discussions">
      <div class="convo-col-head">
        <div class="row" style="justify-content:space-between"><h1 style="font-size:16px">Conversations</h1>
          <button type="button" class="btn-ghost btn-icon" id="refresh" aria-label="Actualiser">${icon("refresh")}</button></div>
        ${searchInput("search", "Nom, pseudo, étiquette…", "Rechercher une discussion")}
        <div class="convo-filters" role="group" aria-label="Filtrer les discussions" id="filters">${FILTERS.map(([k, l]) =>
          `<button type="button" data-f="${k}" aria-pressed="${k === filter}">${esc(l)} <span class="count">${counts[k]}</span></button>`).join("")}</div>
        <div id="relance-help" class="relance-help small" hidden></div>
        <details class="advanced"><summary>Plus de filtres</summary><div class="adv-body stack-sm">
          <label class="sr-only" for="crm-role-filter">Rôle</label><select id="crm-role-filter"><option value="all">Tous les rôles</option><option value="buyers">Acheteurs suivis</option><option value="none">Sans achat suivi</option>${["bronze", "silver", "gold", "vip"].map((r) => `<option value="${r}">${CRM_LABELS[r]}</option>`).join("")}</select>
          <label class="sr-only" for="status-filter">Statut client</label><select id="status-filter"><option value="all">Tous les statuts</option><option value="refused">Ont refusé les offres</option>${Object.entries(CONTACT_STATUSES).map(([k, [l]]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select>
          <label class="sr-only" for="crm-sort">Tri</label><select id="crm-sort"><option value="recent">Plus récents</option><option value="spend">Plus gros acheteurs</option><option value="name">Par nom</option></select>
        </div></details>
      </div>
      ${chats.length ? `<ul class="convo-list" id="list" role="listbox" aria-label="Discussions">${chats.map((c) => {
        const f = flags(c), a = crmAccountFor(c.id);
        const qtext = [c.title, c.username, a.profile.nickname, ...(a.profile.tags ?? [])].filter(Boolean).join(" ").toLowerCase();
        return `<li class="convo ${f.unread ? "unread-row" : ""}" role="option" tabindex="0" data-id="${c.id}" data-q="${esc(qtext)}" aria-selected="${c.id === state.selectedChat}">
          ${avatar(c.title)}
          <div style="min-width:0"><div class="name">${c.pinned ? icon("pin") : ""}<span class="t">${esc(c.title)}</span></div>
            <div class="sub">${c.last_message_preview ? esc(c.last_message_preview) : esc(chatStatus(c, state.settings))}</div>
            <div class="crm-card-meta">${roleBadge(c)}${c.contact_status && c.contact_status !== "ACTIVE" ? statusTag(c.contact_status) : ""}${c.ai_suspended ? badge(c.ai_suspended_source === "budget" ? "À examiner" : "IA suspendue", c.ai_suspended_source === "budget" ? "info" : "warn") : ""}${c.resume_requested_at ? badge("Demande de reprise", "info") : ""}</div>
            ${f.relance || f.read ? `<div class="np-meta small relance-meta" hidden><span>${f.relance ? `Priorité ${relance.get(String(c.id)).priority} · ` : ""}${esc(relance.get(String(c.id)).reason)}</span></div>` : ""}
            ${f.notPaid ? notPaidMeta(c, lastOrder.get(String(c.id)), paidSet.has(String(c.id))) : f.review ? `<div class="np-meta small"><span class="np-reason">${esc(c.ai_suspended_reason || "Budget IA par contact atteint")}</span><span>${paidSet.has(String(c.id)) ? "Paiement confirmé" : "Aucun paiement confirmé"}</span></div>` : ""}</div>
          <div class="side"><span>${fmtDate(c.last_message_at)}</span>
            <span class="flags">${f.handoff ? '<span class="flag warn" title="Intervention nécessaire"></span>' : ""}${f.error ? '<span class="flag err" title="Erreur technique récente"></span>' : ""}</span>
            ${f.unread ? `<span class="unread" aria-label="${c.unread} non lus">${c.unread}</span>` : ""}</div></li>`;
      }).join("")}</ul><div id="list-empty" class="hidden">${emptyState("Aucune discussion", "Aucune discussion ne correspond à ces filtres.")}</div>`
      : emptyState("Aucune discussion pour l'instant", "Elles apparaîtront ici dès que tes contacts t'écriront, une fois Telegram Business connecté.", `<a class="btn btn-sm" href="#/app/connexions">Connexions</a>`, "chat")}
    </section>
    <section class="convo-col chat-col" id="chat" aria-label="Discussion"><div class="convo-placeholder">${emptyState("Choisis une discussion", "Son historique, ses réglages et la fiche du contact s'afficheront ici.", "", "chat")}</div></section>
    <aside class="convo-col contact-card" id="card" aria-label="Fiche du contact" ${cardOpen ? "" : "hidden"}></aside>
  </div>`;

  const shell = $("#shell");
  $("#refresh").addEventListener("click", () => window.relaisRender());
  const showRelanceHelp = () => {
    const help = $("#relance-help"), on = filter === "a-relancer" || filter === "a-lire";
    help.hidden = !on;
    $$(".relance-meta").forEach((x) => { x.hidden = !on; });
    if (!on) return;
    if (!relanceInfo) { help.textContent = "Tri indisponible pour le moment : actualise la page. Par prudence, personne n'est proposé."; return; }
    if (filter === "a-lire") { help.textContent = "Lis ces discussions avant d'écrire : contact fragile, âge à vérifier, paiement à contrôler ou problème d'envoi."; return; }
    help.innerHTML = `<p>${esc(RELANCE_TEXT)}</p><button type="button" class="btn-sm" id="relance-copy">Copier le message</button><p class="muted">À envoyer toi-même dans Telegram, 10 à 15 à la fois. Le contact quitte la liste dès que tu lui écris. Le tri peut se tromper : regarde ses derniers messages avant.</p>`;
    $("#relance-copy").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(RELANCE_TEXT); toast("Message copié"); } catch (_) { toast("Copie impossible : sélectionne le texte à la main", true); }
    });
  };
  const applyFilters = () => {
    const query = $("#search").value.trim().toLowerCase(), role = $("#crm-role-filter").value, st = $("#status-filter").value, sort = $("#crm-sort").value;
    const list = $("#list"); if (!list) return;
    const els = $$(".convo", list);
    const byId = (li) => chats.find((c) => String(c.id) === li.dataset.id);
    els.sort((a, b) => {
      const x = byId(a), y = byId(b);
      const pin = Number(y.pinned || 0) - Number(x.pinned || 0); if (pin) return pin;
      if (filter === "a-relancer" && sort === "recent") { const p = relance.get(String(x.id)).priority - relance.get(String(y.id)).priority; if (p) return p; }
      if (sort === "spend") { const tx = crmAccountFor(x.id), ty = crmAccountFor(y.id); return (ty.manual + ty.verified) - (tx.manual + tx.verified); }
      if (sort === "name") return String(x.title).localeCompare(String(y.title), "fr");
      return new Date(y.last_message_at || 0) - new Date(x.last_message_at || 0);
    }).forEach((li) => list.appendChild(li));
    let shown = 0;
    for (const li of els) {
      const c = byId(li), a = crmAccountFor(c.id), r = crmRole(c).role, s = c.contact_status || "ACTIVE";
      let ok = match[filter](flags(c));
      if (ok && query && !li.dataset.q.includes(query)) ok = false;
      if (ok && role === "buyers" && a.manual + a.verified <= 0) ok = false;
      if (ok && role === "none" && a.manual + a.verified > 0) ok = false;
      if (ok && ["bronze", "silver", "gold", "vip"].includes(role) && r !== role) ok = false;
      if (ok && st !== "all") ok = st === "refused" ? ["OFFER_DECLINED", "COMMERCIAL_OPTOUT", "DO_NOT_CONTACT"].includes(s) : s === st;
      li.classList.toggle("hidden", !ok);
      if (ok) shown++;
    }
    $("#list-empty")?.classList.toggle("hidden", shown > 0);
  };
  $("#search").addEventListener("input", applyFilters);
  ["#crm-role-filter", "#status-filter", "#crm-sort"].forEach((s) => $(s).addEventListener("change", applyFilters));
  $$("#filters button").forEach((b) => b.addEventListener("click", () => {
    filter = b.dataset.f;
    $$("#filters button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    history.replaceState(null, "", `#/app/conversations${filter === "toutes" ? "" : "/" + filter}`);
    window.relaisCrumb?.(filter === "toutes" ? "" : FILTERS.find(([k]) => k === filter)[1]);
    showRelanceHelp();
    applyFilters();
  }));
  window.relaisCrumb?.(filter === "toutes" ? "" : FILTERS.find(([k]) => k === filter)[1]);
  showRelanceHelp();
  applyFilters();

  const setCard = (open) => {
    cardOpen = open; $("#card").hidden = !open; shell.classList.toggle("no-card", !open);
    $("#toggle-card")?.setAttribute("aria-expanded", String(open));
    if (open) $("#card .cc-head button")?.focus();
  };
  const open = (li) => {
    state.selectedChat = Number(li.dataset.id);
    $$(".convo").forEach((x) => x.setAttribute("aria-selected", String(x === li)));
    shell.classList.add("has-chat");
    const c = chats.find((x) => x.id === state.selectedChat);
    showChat(c, { setCard, isCardOpen: () => cardOpen, back: () => { shell.classList.remove("has-chat"); li.focus(); } });
  };
  $$(".convo").forEach((li) => {
    li.addEventListener("click", () => open(li));
    li.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(li); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const vis = $$(".convo:not(.hidden)"); const i = vis.indexOf(li);
        vis[e.key === "ArrowDown" ? Math.min(vis.length - 1, i + 1) : Math.max(0, i - 1)]?.focus();
      }
    });
  });
  const sel = $(`.convo[data-id="${state.selectedChat}"]`);
  if (sel) open(sel);
}

async function showChat(c, ui) {
  const col = $("#chat"), card = $("#card"), s = state.settings;
  if (!c) return;
  col.innerHTML = loadingState();
  card.innerHTML = "";
  const [msgs, open, memory, actions] = await Promise.all([
    q(sb.from("messages").select("role, text, created_at").eq("chat_id", c.id).order("created_at", { ascending: false }).limit(80)),
    q(sb.from("replies").select("id, status, due_at, error").eq("chat_id", c.id).order("created_at", { ascending: false }).limit(1)),
    q(sb.from("contact_memory").select("summary").eq("chat_id", c.id).limit(1)),
    q(sb.from("conversation_actions").select("action,status,context,intent,media_ref,telegram_message_id,error,detail,created_at")
      .eq("chat_id", c.id).order("created_at", { ascending: false }).limit(80)).catch(() => []),
  ]);
  if (state.selectedChat !== c.id) return;
  const last = open[0];
  const paused = c.paused_until && new Date(c.paused_until) > new Date();
  const effMode = c.mode_override ?? s.mode;
  const banners = [];
  if (c.ai_suspended) banners.push(alertBox("warn", `<strong>IA suspendue${c.ai_suspended_source === "budget" ? " · À examiner (budget IA atteint, ce n'est pas un refus)" : c.contact_status === "NOT_PAID" ? " · Pas payé" : ""}</strong> depuis ${esc(fmtDate(c.ai_suspended_at))}${c.ai_suspended_reason ? " — " + esc(c.ai_suspended_reason) : ""}. Les messages du contact continuent d'arriver ici ; aucune réponse automatique ne lui est envoyée.
    <span class="row" style="margin-top:6px;gap:6px"><button type="button" class="btn-sm" id="np-reply">${icon("send")}Répondre manuellement</button><button type="button" class="btn-sm" id="np-resume">${icon("play")}Réactiver l'IA</button></span>`, "pause"));
  if (c.ai_suspended && c.resume_requested_at) banners.push(alertBox("info", `Ce contact semble vouloir reprendre (${esc(fmtDate(c.resume_requested_at))}). L'IA reste suspendue tant que tu ne la réactives pas.`, "info"));
  if (c.ai_stopped) banners.push(alertBox("err", `Ce contact a écrit /stopai : l'IA est arrêtée et sa mémoire a été effacée. <button type="button" class="btn-sm" id="restart">Réactiver (s'il te l'a demandé)</button>`));
  if (c.handoff_open) banners.push(alertBox("warn", `<strong>Intervention humaine nécessaire</strong>${c.handoff_reason ? " : " + esc(c.handoff_reason) : ""}. L'IA ne répond plus à cette discussion. <button type="button" class="btn-sm" id="handoff-close">Rendre la main à l'IA</button>`, "hand"));
  if (last?.status === "scheduled") banners.push(alertBox("info", `Réponse de l'IA prévue vers ${esc(fmtDate(last.due_at))}. <button type="button" class="btn-sm" id="cancel">Annuler cette réponse</button>`, "clock"));
  if (last?.status === "sending") banners.push(alertBox("info", `Réponse de l'IA en cours d'envoi à Telegram.`, "clock"));
  const uncVerified = last?.status === "unconfirmed" && /^Vérifié manuellement/.test(last.error || "");
  if (uncVerified) banners.push(alertBox("info", `Envoi non confirmé par Telegram. ${esc(last.error)}.`, "info"));
  if (last?.status === "unconfirmed" && !uncVerified) banners.push(alertBox("warn", `<strong>Envoi non confirmé</strong> : Telegram n'a pas répondu à temps, la dernière réponse de l'IA est peut-être arrivée, peut-être pas. Aucun nouvel essai automatique. Vérifie la conversation dans Telegram puis indique le résultat.
    <span class="row" style="margin-top:6px;gap:6px"><button type="button" class="btn-sm" id="unc-yes">${icon("check")}Il est bien arrivé</button><button type="button" class="btn-sm" id="unc-no">Il n'est pas arrivé</button></span>`, "alert"));
  if (last?.status === "failed") banners.push(alertBox("err", `Dernière réponse non envoyée : ${esc(last.error || "erreur inconnue")} <button type="button" class="btn-sm" id="retry">Réessayer</button>`));

  col.innerHTML = `<div class="chat-head">
      <button type="button" class="btn-ghost btn-icon mobile-back" id="back" aria-label="Retour à la liste">${icon("arrowLeft")}</button>
      ${avatar(c.title)}
      <div class="who"><h2>${esc(c.title)}</h2><p>${c.username ? "@" + esc(c.username) + " · " : ""}${esc(chatStatus(c, s))}</p></div>
      <div class="row" style="gap:6px">
        ${c.ai_suspended ? badge("IA suspendue", "warn", true) : badge(effMode === "off" ? "IA désactivée" : effMode === "auto" && !paused && !c.ai_stopped && !c.handoff_open ? "IA automatique" : effMode === "validation" ? "IA en validation" : paused ? "IA en pause" : c.ai_stopped || c.handoff_open ? "Manuel" : MODES[effMode]?.label ?? effMode, effMode === "auto" && !paused && !c.ai_stopped && !c.handoff_open ? "ok" : "", true)}
        <label class="sr-only" for="mode-o">Mode pour cette discussion</label>
        <select id="mode-o"><option value="" ${!c.mode_override ? "selected" : ""}>Comme le compte (${MODES[s.mode].label})</option>
          ${MODE_KEYS.map((k) => `<option value="${k}" ${c.mode_override === k ? "selected" : ""}>${MODES[k].label}</option>`).join("")}
          <option value="off" ${c.mode_override === "off" ? "selected" : ""}>IA désactivée</option></select>
        ${paused ? `<button type="button" class="btn-sm" id="resume">${icon("play")}Reprendre</button>` : `<button type="button" class="btn-sm" id="pause">${icon("pause")}Pause 1 h</button>`}
        <button type="button" class="btn-ghost btn-icon" id="pin" aria-label="${c.pinned ? "Désépingler" : "Épingler"}" title="${c.pinned ? "Désépingler" : "Épingler"}" aria-pressed="${!!c.pinned}">${icon("pin")}</button>
        <button type="button" class="btn-ghost btn-icon" id="toggle-card" aria-label="Fiche du contact" title="Fiche du contact" aria-controls="card" aria-expanded="${ui.isCardOpen()}">${icon("panel")}</button>
      </div></div>
    <div class="chat-banners">${banners.join("")}</div>
    <div class="thread" id="thread" tabindex="0" aria-label="Historique de la discussion">${threadHtml(msgs, actions, c.title)}</div>
    <div class="chat-foot"><span>${icon("lock")} Messages conservés 30 jours, propres à cette discussion. Les lignes encadrées sont des événements techniques, jamais envoyés au contact.</span>
      <button type="button" class="btn-sm btn-danger" id="clear">${icon("trash")}Effacer la mémoire</button></div>`;
  const th = $("#thread"); th.scrollTop = th.scrollHeight;

  const upd = async (patch, msg) => {
    try { await q(sb.from("chats").update(patch).eq("id", c.id)); toast(msg); Object.assign(c, patch); window.relaisRender(); } catch (e) { fail(e); }
  };
  $("#back").addEventListener("click", ui.back);
  $("#np-resume")?.addEventListener("click", (e) => resumeAi(c, e.currentTarget));
  $("#np-reply")?.addEventListener("click", () => { ui.setCard(true); const d = $("#cc-qualif"); if (d) d.open = true; $("#np-text")?.focus(); });
  $("#toggle-card").addEventListener("click", () => ui.setCard(!ui.isCardOpen()));
  $("#pin").addEventListener("click", () => upd({ pinned: !c.pinned }, c.pinned ? "Discussion désépinglée" : "Discussion épinglée"));
  $("#mode-o").addEventListener("change", (e) => upd({ mode_override: e.target.value || null }, "Mode de la discussion enregistré"));
  $("#pause")?.addEventListener("click", () => upd({ paused_until: new Date(Date.now() + 3600e3).toISOString() }, "Discussion en pause pendant 1 h"));
  $("#resume")?.addEventListener("click", () => upd({ paused_until: null }, "L'assistant reprend cette discussion"));
  $("#restart")?.addEventListener("click", async () => {
    if (await confirmDialog({ title: "Réactiver l'IA pour ce contact ?", message: "Fais-le uniquement si ce contact te l'a demandé.", confirmLabel: "Réactiver" })) upd({ ai_stopped: false }, "IA réactivée pour ce contact");
  });
  $("#handoff-close")?.addEventListener("click", async () => {
    if (await confirmDialog({ title: "Rendre la main à l'IA ?", message: "La situation a été traitée ? L'IA pourra de nouveau répondre à ce contact.", confirmLabel: "Rendre la main" })) upd({ handoff_open: false }, "L'IA peut de nouveau répondre");
  });
  $("#retry")?.addEventListener("click", (e) => busy(e.currentTarget, async () => { try { await api("retry_failed", { reply_id: last.id }); toast("Réponse reprogrammée"); showChat(c, ui); } catch (err) { fail(err); } }));
  const resolveUnc = (delivered) => (e) => busy(e.currentTarget, async () => { try { await api("resolve_unconfirmed", { reply_id: last.id, delivered }); toast(delivered ? "Noté : arrivé selon toi (reste non confirmé par Telegram)" : "Marqué comme non reçu : tu peux réessayer ou répondre toi-même"); showChat(c, ui); } catch (err) { fail(err); } });
  $("#unc-yes")?.addEventListener("click", resolveUnc(true));
  $("#unc-no")?.addEventListener("click", resolveUnc(false));
  $("#cancel")?.addEventListener("click", (e) => busy(e.currentTarget, async () => { try { await api("cancel_scheduled", { chat_id: c.id }); toast("Réponse annulée"); showChat(c, ui); } catch (err) { fail(err); } }));
  $("#clear").addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Effacer la mémoire ?", message: `Les messages conservés de la discussion avec ${c.title} seront effacés. Cette action est définitive.`, confirmLabel: "Effacer", danger: true }))) return;
    try { await api("clear_chat_memory", { chat_id: c.id }); toast("Mémoire effacée"); showChat(c, ui); } catch (e) { fail(e); }
  });

  renderContactCard(c, { actions, memory: memory?.[0]?.summary, ui });
}

// ---------- Fiche du contact ----------
function factsHtml(actions) {
  if (!actions.length) return `<p class="muted" style="margin:0">Aucune action technique enregistrée.</p>`;
  const lastA = actions[0];
  const media = actions.filter((a) => /^SEND_(FREE|PAID)/.test(a.action));
  const sent = media.filter((a) => a.status === "executed" && a.telegram_message_id).length;
  const errs = actions.filter((a) => ["failed", "unconfirmed"].includes(a.status)).length;
  const refused = actions.filter((a) => a.status === "refused").length;
  const pay = actions.find((a) => a.action === "CHECK_PAYMENT_STATUS");
  return `<dl class="kv"><dt>Contexte</dt><dd>${esc(V4_CONTEXTS[lastA.context] || lastA.context || "—")}</dd>
    <dt>Intention</dt><dd>${esc(lastA.intent || "—")}</dd>
    <dt>Dernière action</dt><dd>${esc(lastA.action)} <span class="muted">(${esc(lastA.status)})</span></dd>
    <dt>Médias confirmés</dt><dd>${sent}</dd>
    <dt>Paiement</dt><dd>${pay ? (pay.detail?.confirmed ? "confirmé" : "non confirmé") : "—"}</dd>
    <dt>Erreurs</dt><dd>${errs ? badge(String(errs), "err") : "0"}</dd>
    <dt>Actions refusées</dt><dd>${refused}</dd></dl>`;
}
function renderContactCard(c, { actions, memory, ui }) {
  const card = $("#card");
  const v = crmAccountFor(c.id), p = v.profile;
  card.innerHTML = `<div class="cc-head">${avatar(c.title, true)}<div class="grow"><h2>${esc(p.nickname || c.title)}</h2>
      <div class="crm-card-meta">${roleBadge(c)}${statusTag(c.contact_status)}${c.stars_test ? badge("Test Stars", "info") : ""}</div></div>
      <button type="button" class="btn-ghost btn-icon" id="card-close" aria-label="Fermer la fiche">${icon("x")}</button></div>
    <details class="cc-section" id="cc-qualif" ${c.ai_suspended || c.contact_status === "NOT_PAID" ? "open" : ""}><summary>${icon("tag")}Qualification & reprise manuelle</summary><div class="cc-body" id="cc-np"></div></details>
    <details class="cc-section" open><summary>${icon("info")}Activité de l'assistant</summary><div class="cc-body">${factsHtml(actions)}</div></details>
    <details class="cc-section" open><summary>${icon("image")}Médias envoyés</summary><div class="cc-body" id="cc-media">${loadingState()}</div></details>
    <details class="cc-section" open><summary>${icon("star")}Ventes & paiements</summary><div class="cc-body" id="cc-sales">${loadingState()}</div></details>
    <details class="cc-section"><summary>${icon("send")}Actions manuelles</summary><div class="cc-body" id="cc-manual"></div></details>
    <details class="cc-section"><summary>${icon("user")}Fiche client</summary><div class="cc-body" id="cc-crm"></div></details>
    <details class="cc-section"><summary>${icon("brain")}Mémoire</summary><div class="cc-body">
      <p class="small" style="margin:0">${esc(memory || "Aucune information mémorisée.")}</p>
      <div><button type="button" class="btn-sm" id="clear-summary" ${memory ? "" : "disabled"}>Effacer le résumé</button></div></div></details>`;
  $("#card-close").addEventListener("click", () => { ui.setCard(false); $("#toggle-card")?.focus(); });
  $("#clear-summary").addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Effacer le résumé de ce contact ?", message: "Le résumé mémorisé sera supprimé définitivement.", confirmLabel: "Effacer", danger: true }))) return;
    try { await q(sb.from("contact_memory").delete().eq("chat_id", c.id)); toast("Résumé effacé"); showChat(c, ui); } catch (e) { fail(e); }
  });
  renderQualification(c, ui);
  renderCrm(c);
  renderManual(c);
  loadContactMedia(c);
  loadCommercialBox(c);
}

// Règle anti-répétition : état des photos gratuites pour ce contact (source : media_send_history, confirmée par Telegram).
async function loadContactMedia(c) {
  const box = $("#cc-media"); if (!box) return;
  try {
    const data = await mediaCatalogCall({ action: "contact_media", chat_id: c.id });
    if (state.selectedChat !== c.id || !document.contains(box)) return;
    const st = { sent: "Envoyée (confirmée)", failed: "Échec Telegram (non comptée)", unconfirmed: "Non confirmée (exclue)" };
    const last = data.last_sent;
    box.innerHTML = `<div class="row" style="justify-content:space-between">${badge(data.quota_used_today ? "Quota du jour utilisé" : "Quota du jour disponible", data.quota_used_today ? "warn" : "ok", true)}
        <a class="small" href="#/app/medias">Bibliothèque</a></div>
      <dl class="kv"><dt>Au catalogue</dt><dd>${data.available}</dd><dt>Déjà envoyées</dt><dd>${data.sent_count}</dd><dt>Inédites</dt><dd>${data.unseen}</dd>
        <dt>Dernier envoi</dt><dd>${last ? fmtDate(last.sent_at) : "aucun"}</dd></dl>
      ${data.history.length ? `<div class="thumbs">${data.history.map((h) => `<figure title="${esc(h.error || "")}">
        ${h.url ? `<img src="${esc(h.url)}" alt="Photo envoyée le ${esc(fmtDate(h.sent_at))}" loading="lazy">` : `<div class="ph">${esc(st[h.delivery_status] || h.delivery_status)}</div>`}
        <figcaption>${esc(st[h.delivery_status] || h.delivery_status)}<br>${fmtDate(h.sent_at)}</figcaption></figure>`).join("")}</div>` : `<p class="muted" style="margin:0">Aucune photo envoyée à ce contact.</p>`}
      ${data.available && !data.unseen ? alertBox("info", "Ce contact a déjà vu toutes les photos gratuites : l'IA n'en renverra aucune.") : ""}`;
  } catch (e) {
    box.innerHTML = `<p class="muted" style="margin:0">Indisponible (${esc(e.message)}).</p>`;
  }
}

// Statut commercial, sollicitations, commandes Stars, remboursement, compte de test (admin).
async function loadCommercialBox(c) {
  const box = $("#cc-sales"); if (!box) return;
  try {
    const [orders, events, lastIn] = await Promise.all([
      q(sb.from("star_orders").select("id,status,star_count,delivery,created_at,paid_at,delivered_at,refunded_at,telegram_payment_charge_id,error,source,title,star_offers(title)").eq("chat_id", c.id).order("created_at", { ascending: false }).limit(20)),
      q(sb.from("contact_status_events").select("from_status,to_status,reason,source,created_at").eq("chat_id", c.id).order("created_at", { ascending: false }).limit(5)),
      q(sb.from("messages").select("created_at").eq("chat_id", c.id).eq("role", "contact").order("created_at", { ascending: false }).limit(1)).catch(() => []),
    ]);
    // Offre manuelle : indication immédiate ; le serveur revérifie tout au moment de l'envoi.
    const manualBlocked = manualOfferBlocked({ ...c, last_contact_at: lastIn[0]?.created_at ?? null }, state.settings);
    if (state.selectedChat !== c.id || !document.contains(box)) return;
    const optout = !!c.commercial_optout;
    // Envoi de test : administrateur ET contact = identifiant Telegram explicitement autorisé (revérifié par le serveur).
    const testId = state.settings?.stars_test_tg_user_id;
    const isTestAccount = isAdmin() && !!testId && String(c.tg_chat_id) === String(testId);
    const testOffers = isTestAccount
      ? await q(sb.from("star_offers").select("id,title,star_count,delivery,active,adult_only").eq("active", true).eq("adult_only", false).order("star_count")).catch(() => [])
      : [];
    if (state.selectedChat !== c.id || !document.contains(box)) return;
    const a = crmAccountFor(c.id);
    box.innerHTML = `<dl class="kv"><dt>Statut</dt><dd>${statusTag(c.contact_status)}</dd>
        <dt>Sollicitations</dt><dd>${optout ? "coupées" : "autorisées sur demande explicite"}</dd>
        ${c.commercial_optout_reason ? `<dt>Raison</dt><dd>${esc(c.commercial_optout_reason)}</dd>` : ""}
        <dt>Total suivi</dt><dd>${money(a.manual + a.verified)} <span class="muted">(dont ${money(a.verified)} vérifiés)</span></dd></dl>
      ${c.do_not_contact ? alertBox("err", `<strong>A demandé à ne plus être contacté</strong> (${esc(fmtDate(c.do_not_contact_at))}) : aucun message automatique, sauf s'il reprend lui-même la conversation.`) : ""}
      <div class="row" style="align-items:center"><button class="btn-sm btn-primary" id="v6-manual-offer" type="button" ${manualBlocked ? "disabled" : ""}>Envoyer une offre Stars ⭐</button>
        ${manualBlocked ? `<span class="small muted">${esc(manualBlocked)}</span>` : ""}</div>
      <div class="row"><button class="btn-sm" id="v5-optout" type="button">${optout ? "Rétablir les propositions (s'il le demande)" : "Couper les sollicitations commerciales"}</button></div>
      ${isTestAccount ? `<div class="stack-sm" style="padding:10px;border:1px solid var(--info-line);border-radius:var(--r);background:var(--info-soft)">
          <div class="row" style="justify-content:space-between">${badge("Compte de test autorisé", "info")}<span class="small muted">Administrateur</span></div>
          <div class="row"><button class="btn-sm" id="v5-startest" type="button">${c.stars_test ? "Retirer du test Stars" : "Contact de test Stars"}</button>
            <button class="btn-sm" id="v5-reconcile" type="button">Vérifier les paiements Telegram</button></div>
          <label for="v5-test-offer" class="small">Offre à envoyer</label>
          <select id="v5-test-offer">${testOffers.length ? testOffers.map((o) => `<option value="${o.id}">${esc(o.title)} — ${o.star_count} ⭐ (${o.delivery === "paid_media" ? "média payant" : "pack"})</option>`).join("") : `<option value="">Aucune offre vendable</option>`}</select>
          <div><button class="btn-sm btn-primary" id="v5-send-offer" type="button" ${testOffers.length ? "" : "disabled"}>${icon("send")}Envoyer une offre Stars</button></div>
          <div id="v5-send-result" class="small" role="status"></div><div id="v5-recon" class="small" role="status"></div></div>` : ""}
      ${c.stars_test ? `<p class="small" style="margin:0">${badge("Test Stars", "info")} Seul ce contact peut recevoir les offres Stars tant que la vente reste désactivée.</p>` : ""}
      <h4>Commandes Stars</h4>
      ${orders.length ? `<ul class="crm-history">${orders.map((o) => `<li><span>${esc(o.title || o.star_offers?.title || "—")} · ${o.star_count} ⭐ ${o.source === "manual" ? badge("envoyée par toi", "info") : badge("Elyna", "")}<br>
          <span class="muted small">${orderTimeline(o).map((st) => `${esc(st.label)}${st.at ? ` (${esc(fmtDate(st.at))})` : ""}`).join(" → ")}</span>
          ${o.error && o.status !== "cancelled" ? `<br><span class="small" style="color:var(--err)">${esc(o.error)}</span>` : ""}</span>
        ${badge(ORDER_STATUSES[o.status] || o.status, ORDER_TONES[o.status] || "")}
        ${PAID_STATUSES.includes(o.status) && o.delivery === "invoice_link" ? `<button class="btn-sm btn-danger" data-refund="${o.id}" type="button">Rembourser</button>` : ""}</li>`).join("")}</ul>`
        : `<p class="muted" style="margin:0">Aucune offre Stars présentée à ce contact.</p>`}
      ${events.length ? `<p class="small muted" style="margin:0">Historique : ${events.map((e) => `${esc(CONTACT_STATUSES[e.to_status]?.[0] || e.to_status)} (${esc(e.reason || e.source)}, ${fmtDate(e.created_at)})`).join(" · ")}</p>` : ""}`;
    $("#v6-manual-offer")?.addEventListener("click", () => openManualStarsOffer(c, () => loadCommercialBox(c)));
    $("#v5-optout").addEventListener("click", async (ev) => {
      const btn = ev.currentTarget; // lu avant la confirmation (null après un await)
      const next = !optout;
      if (!next && !(await confirmDialog({ title: "Rétablir les propositions commerciales ?", message: "Fais-le uniquement si ce contact l'a demandé.", confirmLabel: "Rétablir" }))) return;
      await busy(btn, async () => {
        try { const st = await q(sb.rpc("set_commercial_optout", { p_chat: c.id, p_optout: next })); Object.assign(c, { commercial_optout: next, contact_status: st }); toast(next ? "Sollicitations coupées pour ce contact" : "Propositions rétablies"); loadCommercialBox(c); }
        catch (e) { fail(e); }
      });
    });
    $("#v5-startest")?.addEventListener("click", async () => {
      const on = !c.stars_test;
      if (on && !(await confirmDialog({ title: "Contact de test Stars ?", message: "Il pourra recevoir les offres Stars même si la vente est désactivée. Utilise uniquement ton propre second compte Telegram. Un seul contact de test à la fois.", confirmLabel: "Marquer comme test" }))) return;
      try { const r = await api("stars_test_set", { chat_id: c.id, on }); c.stars_test = r.stars_test; toast(r.stars_test ? "Contact de test Stars activé" : "Contact retiré du test Stars"); loadCommercialBox(c); }
      catch (e) { fail(e); }
    });
    $("#v5-send-offer")?.addEventListener("click", async (ev) => {
      const btn = ev.currentTarget; // à lire avant tout await : currentTarget vaut null une fois l'événement terminé
      const offer = testOffers.find((o) => String(o.id) === $("#v5-test-offer").value);
      if (!offer) return;
      if (!(await confirmDialog({ title: `Envoyer « ${offer.title} » (${offer.star_count} ⭐) ?`, message: `Destinataire : ${c.title || "ce compte"} (compte de test uniquement).\nTelegram affichera la photo floutée avec un bouton de paiement ; rien n'est débité tant que tu ne paies pas toi-même.`, confirmLabel: "Envoyer sur Telegram" }))) return;
      btn.disabled = true; const out = $("#v5-send-result"); out.textContent = "Envoi via Telegram Business…";
      try {
        const r = await api("stars_send_test_offer", { chat_id: c.id, offer_id: offer.id });
        out.innerHTML = `<p style="margin:6px 0"><strong>Offre envoyée</strong> le ${fmtDate(r.sent_at)} par <code>${esc(r.method)}</code> · message Telegram n° <strong>${esc(String(r.telegram_message_id))}</strong> · commande ${esc(String(r.order_id).slice(0, 8))} (en attente de paiement)</p>
          <blockquote class="small" style="margin:4px 0;padding:6px 10px;border-left:3px solid var(--border);white-space:pre-wrap">${esc(r.caption)}</blockquote>
          <p class="muted" style="margin:4px 0">Après ton paiement depuis le compte de test, clique sur « Vérifier les paiements Telegram ».</p>`;
        toast("Offre Stars envoyée au compte de test");
      } catch (e) { out.textContent = ""; fail(e); btn.disabled = false; }
    });
    $("#v5-reconcile")?.addEventListener("click", async (ev) => {
      const out = $("#v5-recon"); out.textContent = "Interrogation de Telegram…";
      await busy(ev.currentTarget, async () => {
        try { out.innerHTML = reconcileHtml(await api("stars_reconcile")); } catch (e) { out.textContent = ""; fail(e); }
      });
    });
    $$("[data-refund]", box).forEach((b) => b.addEventListener("click", async () => {
      if (!(await confirmDialog({ title: "Rembourser cet achat en Stars ?", message: "Telegram rend les Stars à l'acheteur ; l'opération est définitive.", confirmLabel: "Rembourser", danger: true }))) return;
      await busy(b, async () => { try { await api("stars_refund", { order_id: b.dataset.refund }); toast("Remboursement effectué par Telegram"); loadCommercialBox(c); } catch (e) { fail(e); } });
    }));
  } catch (e) {
    box.innerHTML = `<p class="muted" style="margin:0">Indisponible (migration Stars non appliquée).</p>`;
  }
}
export function reconcileHtml(r) {
  return `<p style="margin:6px 0">Transactions Stars du bot lues : <strong>${esc(String(r.bot_transactions_seen))}</strong> · solde du bot : <strong>${esc(String(r.bot_balance ?? "?"))}</strong> ⭐ · solde du compte Business : <strong>${esc(String(r.business_balance ?? "non lu"))}</strong></p>
    ${r.matched?.length ? `<ul>${r.matched.map((m) => `<li>${esc(String(m.amount))} ⭐ (${esc(m.transaction_type || "")}) → commande ${esc(String(m.order_id).slice(0, 8))} : ${m.newly_confirmed ? "confirmée maintenant" : esc(ORDER_STATUSES[m.status_before] || m.status_before)}${m.problem ? ` — ${esc(m.problem)}` : ""}</li>`).join("")}</ul>` : `<p class="muted" style="margin:4px 0">Aucun paiement ne correspond à une commande.</p>`}
    <p class="muted" style="margin:4px 0">Événements reçus : ${(r.recent_events || []).map((e) => esc(e.kind)).join(", ") || "aucun"} · diagnostics : ${(r.diagnostics || []).length}</p>`;
}

// Envoi MANUEL de l'aperçu ou du lien configurés (Aperçus & ventes) à CE contact. Aucun envoi automatique.
function renderManual(c) {
  const box = $("#cc-manual"); if (!box) return;
  if (c.ai_stopped) { box.innerHTML = `<p class="muted" style="margin:0">Indisponible : ce contact a arrêté l'IA (/stopai).</p>`; return; }
  if (c.do_not_contact || c.contact_status === "NOT_PAID" || c.commercial_optout) {
    box.innerHTML = `<p class="muted" style="margin:0">Aucun envoi commercial : ce contact a ${c.do_not_contact ? "demandé à ne plus être contacté" : "refusé les offres payantes"}. Tu peux toujours lui répondre dans « Qualification & reprise manuelle ».</p>`;
    return;
  }
  box.innerHTML = `<p class="small muted" style="margin:0">Envoie toi-même la photo d'aperçu ou le lien configurés dans <a href="#/app/automatisations">Automatisations</a>. Un aperçu et un lien maximum par contact ; aucune relance après un refus.</p>
    <label class="check"><input id="pc-consent" type="checkbox"> Ce contact a demandé et accepté cet envoi.</label>
    <label class="check"><input id="pc-age" type="checkbox"> Pour un lien adulte : âge et accès vérifiés par la plateforme.</label>
    <div class="row"><button type="button" id="pc-send-photo" class="btn-sm">${icon("image")}Envoyer l'aperçu</button><button type="button" id="pc-send-offer" class="btn-sm">${icon("external")}Envoyer le lien</button></div>
    <div id="pc-log" class="small"></div>`;
  const refreshHistory = async () => {
    try {
      const { history } = await previewSalesCall("contact_history", { chat_id: c.id });
      if (!document.contains(box)) return;
      $("#pc-log").innerHTML = `<p class="muted" style="margin:0">Historique : ${(history ?? []).length} envoi(s) manuel(s)</p>` +
        (history ?? []).map((x) => `<p style="margin:2px 0">${esc(x.action === "preview" ? "Aperçu" : "Lien")} · ${esc(x.state)} · ${fmtDate(x.created_at)}</p>`).join("");
    } catch (_) { /* module non configuré : pas d'historique */ }
  };
  const send = async (action, btn) => {
    if (!$("#pc-consent").checked) return toast("Confirme la demande du contact", true);
    if (action === "send_offer" && !$("#pc-age").checked) return toast("Vérification d'âge et accès requis pour le lien", true);
    if (!(await confirmDialog({ title: action === "send_preview" ? "Envoyer la photo d'aperçu ?" : "Envoyer le lien commercial ?", message: `Destinataire : ${c.title}. Le message part immédiatement sur Telegram.`, confirmLabel: "Envoyer sur Telegram" }))) return;
    await busy(btn, async () => {
      try {
        await previewSalesCall(action, { chat_id: c.id, owner_approved: true, consent_confirmed: true, platform_age_verified: $("#pc-age").checked });
        toast("Message envoyé sur Telegram"); $("#pc-consent").checked = false; refreshHistory();
      } catch (err) { fail(err); }
    });
  };
  $("#pc-send-photo").addEventListener("click", (e) => send("send_preview", e.currentTarget));
  $("#pc-send-offer").addEventListener("click", (e) => send("send_offer", e.currentTarget));
  refreshHistory();
}

function renderCrm(c) {
  const box = $("#cc-crm"); if (!box) return;
  const v = crmAccountFor(c.id), p = v.profile;
  const history = v.sales.slice(0, 20).map((x) => `<li><span>${esc(x.note || "Achat saisi")} · ${fmtDate(x.created_at, false)}</span><strong>${money(x.amount_cents)}</strong> <button type="button" class="btn-sm btn-danger crm-remove-sale" data-id="${esc(x.id)}">Supprimer</button></li>`).join("");
  const verified = v.realPayments.slice(0, 8).map((x) => `<li><span>Paiement Dropp confirmé · ${fmtDate(x.confirmed_at, false)}</span><strong>${money(Math.round(Number(x.amount) * 100))}</strong></li>`).join("");
  box.innerHTML = `<div class="crm-kpis">
      <div><small>Total suivi</small><strong>${money(v.verified + v.manual)}</strong></div><div><small>Saisi à la main</small><strong>${money(v.manual)}</strong></div>
      <div><small>Vérifié par Dropp</small><strong>${money(v.verified)}</strong></div><div><small>Achats suivis</small><strong>${v.manualCount + v.verifiedCount}</strong></div></div>
    <p class="crm-disclaimer">Les achats saisis manuellement ne sont pas des paiements vérifiés.</p>
    <form id="crm-profile" class="crm-form">
      <label>Nom interne<input id="crm-nickname" maxlength="80" placeholder="Surnom pour retrouver ce contact" value="${esc(p.nickname || "")}"></label>
      <label>Étiquettes (virgules)<input id="crm-tags" maxlength="250" placeholder="Fidèle, à relancer" value="${esc((p.tags || []).join(", "))}"></label>
      <label>Rôle<select id="crm-override"><option value="" ${!p.role_override ? "selected" : ""}>Automatique selon les achats</option>
        ${["none", "bronze", "silver", "gold", "vip"].map((x) => `<option value="${x}" ${p.role_override === x ? "selected" : ""}>${CRM_LABELS[x]} (manuel)</option>`).join("")}</select></label>
      <label class="crm-wide">Notes privées<textarea id="crm-notes" maxlength="2000" rows="3" placeholder="Informations pratiques, sans données sensibles">${esc(p.notes || "")}</textarea></label>
      <div class="crm-wide"><button type="submit" class="btn-primary btn-sm">Enregistrer la fiche</button></div></form>
    <h4>Achat saisi à la main</h4>
    <form id="crm-sale" class="crm-form">
      <label>Montant (€)<input id="crm-sale-amount" type="number" min="0.01" max="100000" step="0.01" placeholder="19.90" required></label>
      <label>Libellé<input id="crm-sale-note" maxlength="120" placeholder="Lien Dropp - Pack photo" required></label>
      <div class="crm-wide"><button type="submit" class="btn-sm">Ajouter l'achat manuel</button></div></form>
    <ul class="crm-history">${history || "<li>Aucun achat enregistré manuellement.</li>"}</ul>
    <h4>Paiements vérifiés</h4><ul class="crm-history">${verified || "<li>Aucun paiement Dropp synchronisé.</li>"}</ul>
    <p class="small muted" style="margin:0">Seuils des rôles : <a href="#/app/contacts">Contacts › Seuils</a>.</p>`;
  $("#crm-profile").addEventListener("submit", async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const nickname = $("#crm-nickname").value.trim().slice(0, 80) || null;
        const notes = $("#crm-notes").value.trim().slice(0, 2000) || null;
        const tags = [...new Set($("#crm-tags").value.split(",").map((s) => s.trim()).filter(Boolean))].slice(0, 8);
        if (tags.some((t) => t.length > 32)) throw new Error("Étiquette limitée à 32 caractères");
        await q(sb.from("crm_contact_profiles").upsert({ user_id: state.session.user.id, chat_id: c.id, nickname, notes, tags, role_override: $("#crm-override").value || null }, { onConflict: "chat_id" }));
        toast("Fiche client enregistrée"); window.relaisRender();
      } catch (err) { fail(err); }
    });
  });
  $("#crm-sale").addEventListener("submit", async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const cents = crmSafeCents($("#crm-sale-amount").value);
        const note = $("#crm-sale-note").value.trim().slice(0, 120);
        if (!note) throw new Error("Indique un libellé pour cet achat");
        await q(sb.from("crm_manual_sales").insert({ user_id: state.session.user.id, chat_id: c.id, amount_cents: cents, note }));
        toast("Achat manuel ajouté (non vérifié par Dropp)"); window.relaisRender();
      } catch (err) { fail(err); }
    });
  });
  $$(".crm-remove-sale", box).forEach((b) => b.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Supprimer cet achat saisi ?", message: "L'achat saisi manuellement sera retiré du total suivi.", confirmLabel: "Supprimer", danger: true }))) return;
    try { await q(sb.from("crm_manual_sales").delete().eq("id", b.dataset.id).eq("chat_id", c.id)); toast("Achat manuel supprimé"); window.relaisRender(); } catch (err) { fail(err); }
  }));
}

// ---------- Page Contacts ----------
export async function viewContacts(main) {
  main.innerHTML = pageHeader("Contacts", "Tous tes contacts Telegram, leur rôle, leurs achats suivis et leur statut commercial.") + loadingState();
  const chats = await q(sb.from("chats").select("id,title,username,contact_status,last_message_at,pinned,ai_stopped,handoff_open,commercial_optout").order("last_message_at", { ascending: false, nullsFirst: false }).limit(500));
  await crmLoad(chats);
  const t = crmThresholds();
  const counts = { all: chats.length, buyers: chats.filter((c) => { const a = crmAccountFor(c.id); return a.manual + a.verified > 0; }).length };
  main.innerHTML = `${pageHeader("Contacts", "Tous tes contacts Telegram, leur rôle, leurs achats suivis et leur statut commercial.")}
    <section class="card card-flush">
      <div class="filter-bar" style="padding:14px 20px 0">${searchInput("ct-search", "Nom, pseudo, étiquette…", "Rechercher un contact")}
        ${segmented("ct-role", [["all", "Tous", counts.all], ["buyers", "Acheteurs", counts.buyers], ["vip", "VIP"], ["gold", "Or"], ["silver", "Argent"], ["bronze", "Bronze"]], "all", "Filtrer par rôle")}
        <label class="sr-only" for="ct-sort">Tri</label><select id="ct-sort"><option value="recent">Plus récents</option><option value="spend">Plus gros acheteurs</option><option value="name">Par nom</option></select></div>
      <div id="ct-table"></div></section>
    <section class="panel" style="margin-top:16px" aria-labelledby="th-title">
      <div class="panel-head"><div><h2 id="th-title">Seuils des rôles</h2><p>Bronze à partir de 1 €. Les rôles se basent sur le total suivi (vérifié + saisi). S'applique à toutes tes discussions.</p></div></div>
      <form id="crm-thresholds" class="form-grid" style="grid-template-columns:repeat(3,minmax(0,1fr))">
        <div class="field"><label for="crm-silver">Argent, à partir de (€)</label><input id="crm-silver" type="number" step="0.01" min="1.01" max="999999" required value="${(t.silver_cents / 100).toFixed(2)}"></div>
        <div class="field"><label for="crm-gold">Or, à partir de (€)</label><input id="crm-gold" type="number" step="0.01" min="1.01" max="999999" required value="${(t.gold_cents / 100).toFixed(2)}"></div>
        <div class="field"><label for="crm-vip">VIP, à partir de (€)</label><input id="crm-vip" type="number" step="0.01" min="1.01" max="999999" required value="${(t.vip_cents / 100).toFixed(2)}"></div>
        <div class="wide"><button type="submit" class="btn-primary">Enregistrer les seuils</button></div></form>
    </section>`;
  let role = "all";
  const draw = () => {
    const query = $("#ct-search").value.trim().toLowerCase(), sort = $("#ct-sort").value;
    let rows = chats.filter((c) => {
      const a = crmAccountFor(c.id);
      const txt = [c.title, c.username, a.profile.nickname, ...(a.profile.tags ?? [])].filter(Boolean).join(" ").toLowerCase();
      if (query && !txt.includes(query)) return false;
      if (role === "buyers") return a.manual + a.verified > 0;
      if (role !== "all") return crmRole(c).role === role;
      return true;
    });
    rows = rows.sort((x, y) => sort === "name" ? String(x.title).localeCompare(String(y.title), "fr")
      : sort === "spend" ? (crmAccountFor(y.id).manual + crmAccountFor(y.id).verified) - (crmAccountFor(x.id).manual + crmAccountFor(x.id).verified)
      : new Date(y.last_message_at || 0) - new Date(x.last_message_at || 0));
    $("#ct-table").innerHTML = dataTable({
      caption: "Contacts", empty: "Aucun contact ne correspond.",
      rowAttrs: (c) => `class="clickable" data-id="${c.id}" tabindex="0"`,
      columns: [
        { label: "Contact", render: (c) => `<div class="row" style="flex-wrap:nowrap">${avatar(c.title)}<div style="min-width:0"><div class="cell-title">${esc(crmAccountFor(c.id).profile.nickname || c.title)}</div><div class="cell-sub">${c.username ? "@" + esc(c.username) : esc(c.title)}</div></div></div>` },
        { label: "Rôle", render: (c) => roleBadge(c) },
        { label: "Total suivi", cls: "num", render: (c) => { const a = crmAccountFor(c.id); return `${money(a.manual + a.verified)}${a.verified ? `<div class="cell-sub">${money(a.verified)} vérifiés</div>` : ""}`; } },
        { label: "Statut", render: (c) => `${statusTag(c.contact_status)}${c.handoff_open ? " " + badge("Intervention", "warn") : ""}${c.ai_stopped ? " " + badge("/stopai", "err") : ""}` },
        { label: "Étiquettes", render: (c) => esc((crmAccountFor(c.id).profile.tags || []).join(", ")) || '<span class="muted">—</span>' },
        { label: "Dernier message", render: (c) => `<span class="nowrap">${fmtDate(c.last_message_at)}</span>` },
      ], rows });
    $$("#ct-table tr[data-id]").forEach((tr) => {
      const go = () => { state.selectedChat = Number(tr.dataset.id); location.hash = "#/app/conversations"; };
      tr.addEventListener("click", go);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    });
  };
  $("#ct-search").addEventListener("input", draw);
  $("#ct-sort").addEventListener("change", draw);
  bindSegmented($("#ct-role"), (v) => { role = v; draw(); });
  draw();
  $("#crm-thresholds").addEventListener("submit", async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => {
      try {
        const silver = crmSafeCents($("#crm-silver").value), gold = crmSafeCents($("#crm-gold").value), vip = crmSafeCents($("#crm-vip").value);
        if (!(100 < silver && silver < gold && gold < vip)) throw new Error("Seuils requis : Bronze < Argent < Or < VIP");
        await q(sb.from("crm_tier_settings").upsert({ user_id: state.session.user.id, silver_cents: silver, gold_cents: gold, vip_cents: vip }));
        toast("Seuils enregistrés"); window.relaisRender();
      } catch (err) { fail(err); }
    });
  });
}

// ---------- V6 « Pas payé » : qualification, contrôle de l'IA et reprise manuelle ----------
function notPaidMeta(c, order, paid) {
  const reason = c.ai_suspended_reason || c.commercial_optout_reason || "Refus commercial";
  return `<div class="np-meta small">
    <span title="Date du refus">${icon("clock")}${esc(fmtDate(c.ai_suspended_at || c.status_updated_at))}</span>
    <span class="np-reason" title="${esc(reason)}">${esc(reason)}</span>
    <span>${order ? `Dernière offre : ${esc(order.star_offers?.title ?? "offre")} · ${esc(ORDER_STATUSES[order.status] ?? order.status)}` : "Aucune offre présentée"}</span>
    <span>${paid ? badge("Paiement confirmé", "ok") : "Aucun paiement confirmé"}</span></div>`;
}

async function resumeAi(c, btn) {
  if (!(await confirmDialog({ title: "Réactiver l'IA pour ce contact ?", message: "L'assistant pourra de nouveau lui répondre automatiquement. La catégorie « " + (CONTACT_STATUSES[c.contact_status]?.[0] ?? "") + " » est conservée et aucune offre ne lui sera proposée sans nouvelle demande explicite de sa part.", confirmLabel: "Réactiver l'IA" }))) return;
  await busy(btn, async () => {
    try { await api("chat_ai_resume", { chat_id: c.id }); Object.assign(c, { ai_suspended: false, ai_suspended_reason: null, resume_requested_at: null }); toast("IA réactivée pour ce contact"); window.relaisRender(); }
    catch (e) { fail(e); }
  });
}

async function renderQualification(c, ui) {
  const box = $("#cc-np"); if (!box) return;
  const events = await q(sb.from("contact_status_events").select("from_status,to_status,reason,source,created_at").eq("chat_id", c.id).order("created_at", { ascending: false }).limit(10)).catch(() => []);
  if (!document.contains(box)) return;
  const label = (k) => CONTACT_STATUSES[k]?.[0] ?? k;
  const src = { ai: "Assistant", owner: "Toi", system: "Système", payment: "Paiement" };
  const dnc = c.contact_status === "DO_NOT_CONTACT";
  box.innerHTML = `
    <dl class="facts">
      <dt>Catégorie</dt><dd>${statusTag(c.contact_status)}</dd>
      <dt>IA</dt><dd>${c.ai_suspended ? badge("Suspendue", "warn", true) + ` <span class="muted">${c.ai_suspended_source === "owner" ? "par toi" : c.ai_suspended_source === "budget" ? "budget IA atteint (À examiner)" : "après un refus"}</span>` : badge("Active selon le mode", "ok", true)}</dd>
    </dl>
    <details class="advanced"><summary>Voir le motif du classement</summary><div class="adv-body">
      ${c.ai_suspended_reason || c.commercial_optout_reason ? `<p class="small" style="margin:0 0 6px"><strong>Motif :</strong> ${esc(c.ai_suspended_reason || c.commercial_optout_reason)}</p>` : ""}
      ${events.length ? `<ul class="list small">${events.map((e) => `<li><span>${esc(fmtDate(e.created_at))} · ${esc(src[e.source] ?? e.source)} : ${esc(label(e.from_status))} → ${esc(label(e.to_status))}${e.reason ? `<br><span class="muted">${esc(e.reason)}</span>` : ""}</span></li>`).join("")}</ul>` : `<p class="muted small" style="margin:0">Aucun changement enregistré.</p>`}
    </div></details>
    <div class="row" style="gap:6px">${c.ai_suspended
      ? `<button type="button" class="btn-sm" id="np-card-resume">${icon("play")}Réactiver l'IA</button>`
      : `<button type="button" class="btn-sm" id="np-card-suspend">${icon("pause")}Suspendre l'IA</button>`}</div>
    <form id="np-cat" class="stack-sm">
      <div class="field"><label for="np-status">Changer la catégorie</label>
        <select id="np-status" ${dnc ? "disabled" : ""}>${OWNER_CATEGORIES.map((k) => `<option value="${k}" ${k === c.contact_status ? "selected" : ""}>${esc(label(k))}</option>`).join("")}${OWNER_CATEGORIES.includes(c.contact_status) ? "" : `<option selected disabled>${esc(label(c.contact_status))}</option>`}</select>
        <p class="hint">${dnc ? "Ce contact a demandé à ne plus être contacté : cette demande ne peut pas être levée ici." : "Ne change pas l'état de l'IA : la réactivation reste un choix séparé."}</p></div>
      <button type="submit" class="btn-sm" ${dnc ? "disabled" : ""}>Enregistrer la catégorie</button>
    </form>
    <form id="np-reply-form" class="stack-sm">
      <div class="field"><label for="np-text">Répondre manuellement</label>
        <textarea id="np-text" rows="3" maxlength="4000" placeholder="Ton message, envoyé depuis ton compte Telegram Business"></textarea>
        <p class="hint">Envoyé tel quel au contact. ${c.ai_suspended ? "L'IA reste suspendue après ton message." : "L'IA marque une pause comme lorsque tu réponds depuis Telegram."}${c.do_not_contact ? " Ce contact a demandé à ne plus être contacté : réponse possible seulement à un nouveau message de sa part." : ""}</p></div>
      <button type="submit" class="btn-sm btn-primary">${icon("send")}Envoyer</button>
    </form>`;
  $("#np-card-resume")?.addEventListener("click", (e) => resumeAi(c, e.currentTarget));
  $("#np-card-suspend")?.addEventListener("click", async (e) => {
    const reason = await promptDialog({ title: "Suspendre l'IA pour ce contact ?", label: "Motif (les réponses automatiques en attente seront annulées)", value: "Suspension manuelle", maxlength: 300, confirmLabel: "Suspendre l'IA" });
    if (reason === null) return;
    await busy(e.currentTarget, async () => { try { await api("chat_ai_suspend", { chat_id: c.id, reason }); toast("IA suspendue pour ce contact"); window.relaisRender(); } catch (err) { fail(err); } });
  });
  $("#np-cat").addEventListener("submit", async (e) => {
    e.preventDefault();
    const to = $("#np-status").value;
    if (to === c.contact_status) return toast("Catégorie inchangée");
    if (to === "DO_NOT_CONTACT" && !(await confirmDialog({ title: "Marquer « Ne plus contacter » ?", message: "Ce choix ne pourra pas être annulé depuis le tableau de bord.", confirmLabel: "Confirmer", danger: true }))) return;
    await busy(e.submitter, async () => {
      try { await api("chat_set_category", { chat_id: c.id, status: to }); toast(`Catégorie : ${label(to)}${c.ai_suspended ? " (l'IA reste suspendue)" : ""}`); window.relaisRender(); }
      catch (err) { fail(err); }
    });
  });
  $("#np-reply-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("#np-text").value.trim();
    if (!text) return toast("Écris d'abord ton message", true);
    if (!(await confirmDialog({ title: `Envoyer ce message à ${c.title ?? "ce contact"} ?`, message: text.length > 220 ? text.slice(0, 220) + "…" : text, confirmLabel: "Envoyer" }))) return;
    await busy(e.submitter, async () => {
      try { await api("send_manual", { chat_id: c.id, text }); toast("Message envoyé"); $("#np-text").value = ""; showChat(c, ui); }
      catch (err) { fail(err); }
    });
  });
}
