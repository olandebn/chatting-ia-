// Relais IA V6 — routeur, coquille d'application et pages publiques.
import { sb, state, BRAND, q, fail, MODES, setMode, loadAccount, isAdmin, lever, bindLever, planCard } from "./core.js";
import { $, $$, esc, icon, toast } from "./ui.js";
import { viewOverview } from "./pages/overview.js";
import { viewConversations, viewContacts } from "./pages/conversations.js";
import { viewStats } from "./pages/stats.js";
import { viewMedia, resetVault } from "./pages/media.js";
import { viewOffers } from "./pages/offers.js";
import { viewAiConfig, viewPersona, viewAutomations } from "./pages/ai.js";
import { viewAiQuality } from "./pages/quality.js";
import { viewConnections, viewSettings, viewLogs, viewAdmin } from "./pages/admin.js";
import { viewSocialAutomation } from "./social.js";
import { fmtDate } from "./ui.js";

const root = document.getElementById("root");

// ---------- Navigation ----------
const NAV = [
  ["Principal", [["accueil", "Vue d'ensemble", "home"], ["conversations", "Conversations", "chat"], ["contacts", "Contacts", "users"], ["stats", "Statistiques", "chart"]]],
  ["Contenu & ventes", [["medias", "Bibliothèque média", "image"], ["offres", "Offres & paiements", "star"], ["publications", "Publications sociales", "share"]]],
  ["Intelligence artificielle", [["ia", "Configuration IA", "cpu"], ["personnalite", "Personnalité & mémoire", "brain"], ["qualite", "Qualité IA", "sparkle"], ["automatisations", "Automatisations", "zap"]]],
  ["Administration", [["connexions", "Connexions & intégrations", "plug"], ["parametres", "Paramètres", "settings"], ["journaux", "Journaux & diagnostics", "list"], ["admin", "Administration", "shield", true]]],
];
// Anciennes adresses (V5) → nouvelles pages.
const LEGACY = { controle: "ia/comportement", apprentissage: "qualite", liens: "offres/offres", "preview-sales": "medias", photos: "medias/coffre", compte: "parametres", social: "publications" };

const VIEWS = {
  accueil: viewOverview, conversations: viewConversations, contacts: viewContacts, stats: viewStats,
  medias: viewMedia, offres: viewOffers,
  publications: (main) => viewSocialAutomation(main, { sb, esc, toast, fail, fmtDate }),
  ia: viewAiConfig, personnalite: viewPersona, qualite: viewAiQuality, automatisations: viewAutomations,
  connexions: viewConnections, parametres: viewSettings, journaux: viewLogs, admin: viewAdmin,
};

function pageInfo(key) {
  for (const [group, items] of NAV) for (const it of items) if (it[0] === key) return { group, label: it[1], adminOnly: !!it[3] };
  return null;
}

// ---------- Routeur ----------
function route() { return (location.hash.replace(/^#/, "") || "/").split("/").filter(Boolean); }
let renderSeq = 0;
async function render() {
  const [a, b, c] = route();
  try {
    if (!a) return renderLanding();
    if (a === "connexion") return renderAuth("login");
    if (a === "inscription") return renderAuth("signup");
    if (a === "nouveau-mot-de-passe") return renderNewPassword();
    if (a === "guide") return renderGuide();
    if (a === "app") {
      if (!state.session) { location.hash = "#/connexion"; return; }
      if (LEGACY[b]) { location.replace("#/app/" + LEGACY[b]); return; }
      return renderApp(b || "accueil", c || "");
    }
    location.hash = "#/";
  } catch (e) { fail(e); }
}
window.addEventListener("hashchange", render);
// API de rafraîchissement pour les pages (évite les imports circulaires).
window.relaisRender = render;

// ---------- Coquille ----------
async function refreshCounts() {
  const [handoff, errors] = await Promise.all([
    sb.from("chats").select("id", { count: "exact", head: true }).eq("handoff_open", true),
    sb.from("replies").select("id", { count: "exact", head: true }).in("status", ["failed", "unconfirmed"]).gte("created_at", new Date(Date.now() - 864e5).toISOString()),
  ]).catch(() => [{}, {}]);
  state.counts = { handoff: handoff?.count ?? 0, errors: errors?.count ?? 0 };
}

function sidebarHtml(page) {
  const ov = state.overview;
  const counts = { accueil: [ov?.pending_drafts ?? 0, "warn"], qualite: [ov?.pending_examples ?? 0, ""], conversations: [state.counts.handoff ?? 0, "err"], journaux: [state.counts.errors ?? 0, "err"] };
  const groups = NAV.map(([title, items]) => {
    const visible = items.filter((it) => !it[3] || isAdmin());
    return `<div class="nav-group"><h2>${esc(title)}</h2><ul>${visible.map(([k, l, ic]) => {
      const [n, tone] = counts[k] || [0, ""];
      return `<li><a class="side-link" href="#/app/${k}" ${k === page ? 'aria-current="page"' : ""}>${icon(ic)}<span>${esc(l)}</span>${n ? `<span class="count ${tone}" aria-label="${n} en attente">${n > 99 ? "99+" : n}</span>` : ""}</a></li>`;
    }).join("")}</ul></div>`;
  }).join("");
  const mode = MODES[state.settings?.mode ?? "observation"];
  return `<div class="sidebar-top"><a class="brand" href="#/app/accueil"><span class="brand-mark"><span></span></span>${BRAND}</a></div>
    <nav class="nav" aria-label="Navigation principale">${groups}</nav>
    <div class="side-foot"><a class="mode-pill" href="#/app/ia/comportement" title="Changer de mode"><i></i>Mode ${esc(mode.label)}</a>
      <div class="user">${icon("user")}<span>${esc(ov?.profile?.email ?? "")}</span></div>
      <a class="side-link" href="#/guide" style="padding-left:0">${icon("book")}<span>Guide</span></a></div>`;
}

let shellReady = false;
async function renderApp(page, tab) {
  const seq = ++renderSeq;
  const info = pageInfo(page);
  if (!info) { location.replace("#/app/accueil"); return; }
  if (!state.overview || page === "accueil") await Promise.all([loadAccount(), refreshCounts()]);
  if (seq !== renderSeq) return;
  if (info.adminOnly && !isAdmin()) { location.replace("#/app/accueil"); return; }
  if (!shellReady || !$("#main")) {
    root.innerHTML = `<a class="skip-link" href="#main">Aller au contenu</a>
    <div class="app"><aside class="sidebar" id="sidebar"></aside><div class="backdrop" id="backdrop"></div>
      <div class="workspace"><header class="topbar"><button type="button" class="btn-ghost btn-icon menu-btn" id="menu-btn" aria-expanded="false" aria-controls="sidebar" aria-label="Ouvrir le menu">${icon("menu")}</button>
        <nav class="breadcrumb" aria-label="Fil d'Ariane" id="crumbs"></nav><div class="spacer"></div>
        <a class="btn btn-ghost btn-sm" href="#/guide">${icon("book")}<span class="hide-sm">Guide</span></a></header>
        <main class="main" id="main" tabindex="-1"></main></div></div>`;
    shellReady = true;
    const sidebar = $("#sidebar"), btn = $("#menu-btn"), backdrop = $("#backdrop");
    const setOpen = (open) => { sidebar.classList.toggle("open", open); backdrop.classList.toggle("show", open); btn.setAttribute("aria-expanded", String(open)); if (open) $(".side-link", sidebar)?.focus(); };
    btn.addEventListener("click", () => setOpen(!sidebar.classList.contains("open")));
    backdrop.addEventListener("click", () => setOpen(false));
    sidebar.addEventListener("click", (e) => { if (e.target.closest("a")) setOpen(false); });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && sidebar.classList.contains("open")) { setOpen(false); btn.focus(); } });
  }
  $("#sidebar").innerHTML = sidebarHtml(page);
  $("#crumbs").innerHTML = `<ol><li>${esc(info.group)}</li><li><a href="#/app/${page}" ${tab ? "" : 'aria-current="page"'}>${esc(info.label)}</a></li><li id="crumb-tab" ${tab ? "" : "hidden"} aria-current="page"></li></ol>`;
  document.title = `${info.label} · ${BRAND}`;
  const main = $("#main");
  main.className = "main";
  main.innerHTML = "";
  window.scrollTo(0, 0);
  try { await VIEWS[page](main, tab); }
  catch (e) { if (seq === renderSeq) { fail(e); main.insertAdjacentHTML("beforeend", `<div class="panel">${esc(e.message || String(e))}</div>`); } }
}
/** Les pages à onglets renseignent le dernier maillon du fil d'Ariane. */
window.relaisCrumb = (label) => { const li = document.getElementById("crumb-tab"); if (li) { li.hidden = !label; li.textContent = label || ""; } };

// ---------- Site public ----------
const brand = (href = "#/") => `<a class="brand" href="${href}"><span class="brand-mark"><span></span></span>${BRAND}</a>`;
function siteNav() {
  return `<nav class="site-nav">${brand()}<div class="row">
      <a class="btn btn-ghost hide-sm" href="#/guide">Guide</a>
      ${state.session ? `<a class="btn btn-primary" href="#/app/accueil">Mon tableau de bord</a>`
        : `<a class="btn btn-ghost" href="#/connexion">Se connecter</a><a class="btn btn-primary" href="#/inscription">Créer un compte</a>`}
    </div></nav>`;
}
function siteFoot() {
  return `<footer class="site-foot"><div><a href="#/guide">Guide</a><a href="#/connexion">Espace client</a></div>
    <div>© ${new Date().getFullYear()} ${BRAND}. Les contacts peuvent écrire /stopai à tout moment.</div></footer>`;
}
function publicPage() { shellReady = false; window.scrollTo(0, 0); }

const DEMO = {
  observation: { bubbles: [["in", "coucou, t'es dispo ce soir ?"], ["ghost", "L'assistant lit, rien n'est envoyé"]],
    caption: "Observation : tu vois tout passer dans le tableau de bord, sans aucun envoi." },
  validation: { bubbles: [["in", "coucou, t'es dispo ce soir ?"], ["draft", "Hello ! Ce soir ça va être compliqué, demain plutôt ? 😊"]],
    caption: "Validation : le brouillon arrive dans ton Telegram, tu l'envoies ou tu l'ignores d'un tap." },
  auto: { bubbles: [["in", "coucou, t'es dispo ce soir ?"], ["out", "Hello ! Ce soir ça va être compliqué, demain plutôt ? 😊"]],
    caption: "Automatique : la réponse part après le délai choisi. Tu réponds toi-même ? L'assistant se met en pause." },
};
const demoChat = (mode) => DEMO[mode].bubbles.map(([k, t]) => `<div class="bubble ${k}">${esc(t)}</div>`).join("");

async function renderLanding() {
  publicPage(); setMode("validation");
  const plans = await q(sb.from("plans").select("*").order("sort")).catch(() => []);
  root.innerHTML = `${siteNav()}
  <main>
    <section class="hero">
      <div>
        <h1>Tes discussions Telegram, tenues même quand tu n'es pas là.</h1>
        <p class="lead">${BRAND} répond dans tes conversations Telegram Business avec ton ton, tes règles et tes liens. Tu choisis s'il observe, s'il te propose des brouillons ou s'il répond seul.</p>
        <div class="row"><a class="btn btn-primary" href="#/inscription">Créer un compte</a><a class="btn" href="#/guide">Lire le guide</a></div>
        <p class="small muted" style="margin-top:16px">7 jours d'essai, 50 messages offerts. Fonctionne avec un compte Telegram Premium (Telegram Business).</p>
      </div>
      <div class="hero-demo">${lever("validation", "demo-lever")}
        <div class="demo-chat" id="demo-chat" aria-live="polite">${demoChat("validation")}</div>
        <p class="demo-caption" id="demo-caption">${DEMO.validation.caption}</p></div>
    </section>
    <section class="section"><h2>Ce que fait l'assistant, et ce qu'il ne fera jamais sans toi</h2>
      <div class="features">${[
        ["var(--val)", "Trois modes de réponse", "Observation, validation avant envoi ou automatique. Tu changes de mode en un clic, pour tout le compte ou pour une seule discussion."],
        ["var(--brand)", "Des délais que tu choisis", "De 1–5 minutes à 8–12 heures. Chaque réponse part à un instant tiré au hasard dans la plage, pour espacer les envois."],
        ["var(--auto)", "Tu restes prioritaire", "Dès que tu écris toi-même dans une discussion, l'assistant attend la durée de reprise que tu as fixée avant de reprendre."],
        ["#5b4b8a", "Il apprend ton style", "Consignes écrites, commande /learn dans Telegram, et tes vraies réponses que tu valides comme exemples. Jamais ses propres messages."],
        ["#8a5a2b", "Tes liens de vente", "Ajoute tes offres et tes liens : il les propose quand la conversation s'y prête, n'invente aucun prix et n'insiste pas après un refus."],
        ["var(--muted)", "Une mémoire par discussion", "Chaque contact a sa propre mémoire, conservée 30 jours. Un contact peut écrire /stopai pour arrêter l'IA et effacer sa mémoire."],
      ].map(([c, t, d]) => `<div class="feature"><div class="dot" style="background:${c}"></div><h3>${t}</h3><p>${d}</p></div>`).join("")}</div>
    </section>
    <section class="section"><h2>Prêt en quatre étapes</h2>
      <ol class="steps panel" style="max-width:760px">
        <li><div><strong>Crée ton compte</strong><p>Adresse e-mail et mot de passe, rien d'autre.</p></div></li>
        <li><div><strong>Lie ton Telegram</strong><p>Un bouton dans ton tableau de bord ouvre le bot avec ton code personnel.</p></div></li>
        <li><div><strong>Ajoute le bot dans Telegram Business</strong><p>Réglages → Telegram Business → Chatbots, puis autorise-le à répondre.</p></div></li>
        <li><div><strong>Choisis ton mode</strong><p>Commence en observation, passe en validation, puis en automatique quand le ton te plaît.</p></div></li>
      </ol></section>
    ${plans.length ? `<section class="section" id="offres"><h2>Les abonnements</h2><div class="plans">${plans.map((p) => planCard(p)).join("")}</div></section>` : ""}
  </main>${siteFoot()}`;
  bindLever($("#demo-lever"), (m) => { setMode(m); $("#demo-chat").innerHTML = demoChat(m); $("#demo-caption").textContent = DEMO[m].caption; });
}

function renderAuth(tab) {
  publicPage(); setMode("observation");
  root.innerHTML = `${siteNav()}<div class="auth-wrap"><div class="auth-card panel">
    <h1>${tab === "login" ? "Content de te revoir" : "Crée ton espace"}</h1>
    <p class="muted">${tab === "login" ? "Connecte-toi pour piloter ton assistant." : "7 jours d'essai et 50 messages offerts, sans carte bancaire."}</p>
    <div class="auth-tabs" role="tablist">
      <button role="tab" aria-selected="${tab === "login"}" data-go="connexion">Connexion</button>
      <button role="tab" aria-selected="${tab === "signup"}" data-go="inscription">Créer un compte</button>
    </div>
    <form id="auth-form">
      ${tab === "signup" ? `<div class="field"><label for="name">Ton prénom ou ton pseudo</label><input id="name" type="text" autocomplete="nickname" required maxlength="60"></div>` : ""}
      <div class="field"><label for="email">Adresse e-mail</label><input id="email" type="email" autocomplete="email" required></div>
      <div class="field"><label for="pw">Mot de passe</label><input id="pw" type="password" autocomplete="${tab === "login" ? "current-password" : "new-password"}" minlength="8" required>
        ${tab === "signup" ? `<p class="hint">8 caractères minimum.</p>` : ""}</div>
      <button class="btn-primary btn-block" type="submit">${tab === "login" ? "Se connecter" : "Créer mon compte"}</button>
    </form>
    ${tab === "login" ? `<p class="small" style="margin-top:14px"><a href="#" id="forgot">Mot de passe oublié ?</a></p>` : ""}
    <p class="small muted" id="auth-msg" style="margin-top:12px" role="status"></p>
  </div></div>`;
  $$("[data-go]").forEach((b) => b.addEventListener("click", () => (location.hash = "#/" + b.dataset.go)));
  $("#auth-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = $("#email").value.trim(), password = $("#pw").value;
    const btn = $("#auth-form button[type=submit]"); btn.disabled = true;
    try {
      if (tab === "login") {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw new Error(error.message === "Invalid login credentials" ? "E-mail ou mot de passe incorrect." : error.message);
        location.hash = "#/app/accueil";
      } else {
        const { data, error } = await sb.auth.signUp({ email, password,
          options: { data: { display_name: $("#name").value.trim() }, emailRedirectTo: location.origin + location.pathname } });
        if (error) throw error;
        if (data.session) location.hash = "#/app/accueil";
        else $("#auth-msg").textContent = "Compte créé. Ouvre l'e-mail de confirmation que tu viens de recevoir pour activer ton espace.";
      }
    } catch (err) { fail(err); } finally { btn.disabled = false; }
  });
  $("#forgot")?.addEventListener("click", async (e) => {
    e.preventDefault();
    const email = $("#email").value.trim();
    if (!email) return toast("Saisis d'abord ton adresse e-mail.", true);
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    if (error) return fail(error);
    $("#auth-msg").textContent = "Si un compte existe pour cette adresse, un lien de réinitialisation vient d'être envoyé.";
  });
}

function renderNewPassword() {
  publicPage();
  root.innerHTML = `${siteNav()}<div class="auth-wrap"><form class="auth-card panel" id="np">
    <h1>Nouveau mot de passe</h1><p class="muted">Choisis un mot de passe d'au moins 8 caractères.</p>
    <div class="field"><label for="pw">Mot de passe</label><input id="pw" type="password" minlength="8" required autocomplete="new-password"></div>
    <button class="btn-primary btn-block" type="submit">Enregistrer le mot de passe</button></form></div>`;
  $("#np").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { error } = await sb.auth.updateUser({ password: $("#pw").value });
    if (error) return fail(error);
    toast("Mot de passe enregistré");
    location.hash = "#/app/accueil";
  });
}

function renderGuide() {
  publicPage(); setMode("auto");
  const back = state.session ? "#/app/personnalite" : "#/";
  root.innerHTML = `${siteNav()}<article class="guide">
    <a class="btn btn-ghost btn-sm" href="${back}">${icon("arrowLeft")}Retour</a>
    <h1>Bien apprendre à ton assistant</h1>
    <p>Trois choses font un assistant qui te ressemble : des consignes claires, de vrais exemples validés, et une mémoire séparée pour chaque contact.</p>
    <h2>À quoi sert l'apprentissage</h2>
    <p>Tu y décris tes préférences : tutoiement ou vouvoiement, longueur des réponses, façon de saluer, vocabulaire, règles de ton activité et réponses aux questions fréquentes. L'assistant les combine avec la mémoire de chaque discussion, sans jamais réutiliser ce qu'un contact a dit dans la discussion d'un autre.</p>
    <p>Une consigne n'envoie rien à elle seule : seuls les modes Validation et Automatique préparent des réponses.</p>
    <h2>Écrire une bonne consigne</h2>
    <p>Une règle courte, précise et vérifiable vaut mieux qu'une longue biographie. Par exemple : « Dans les conversations détendues, je tutoie, je réponds en une à trois phrases et j'évite les formules commerciales. »</p>
    <p>Évite les consignes qui se contredisent, et relis régulièrement celles qui peuvent devenir fausses : prix, disponibilités, horaires. Tu peux en ajouter depuis le tableau de bord ou en envoyant <b>/learn ta consigne</b> en privé au bot.</p>
    <h2>Un langage naturel, pas forcé</h2>
    <p>Si tu écris souvent en abréviations, dis-le : « Quand mon contact parle de façon familière, je peux utiliser mdr, dsl, tkt ou jsp, seulement si ça sonne naturel. » L'assistant adapte le registre au message reçu : pas de « mdr » face à une réclamation sérieuse.</p>
    <ul class="abbr"><li><b>mdr</b> mort de rire</li><li><b>dsl</b> désolé</li><li><b>tkt</b> t'inquiète</li><li><b>stp</b> s'il te plaît</li><li><b>jsp</b> je sais pas</li><li><b>pk</b> pourquoi</li></ul>
    <p>Ne lui demande pas d'en mettre partout : un bon style dépend du contexte et de la relation.</p>
    <h2>Lui apprendre avec tes vraies réponses</h2>
    <p>Réponds toi-même à plusieurs discussions. Chacune de tes réponses arrive dans « Qualité des réponses ». Garde celles qui te représentent bien, corrige-les si besoin, et supprime celles qui contiennent une erreur, un secret ou une information personnelle. Cinq exemples validés suffisent pour démarrer ; davantage et plus variés, c'est mieux.</p>
    <p>Les messages écrits par l'assistant ne deviennent jamais des exemples : ton style évolue uniquement à partir de ce que tu écris.</p>
    <h2>Tester avant d'automatiser</h2>
    <p>Commence en Observation pour ne rien envoyer, puis passe en Validation avec un délai court : tu reçois chaque brouillon dans Telegram et tu décides de l'envoyer. Teste une salutation, une demande d'information, un refus, une question sur tes offres et une conversation sérieuse.</p>
    <p>Trop familier ? Ajoute une consigne plus précise. Trop long ? Demande une ou deux phrases. Quand le ton te convient, passe en Automatique.</p>
    <div class="callout"><strong>Respecter tes contacts</strong>
      <p style="margin:6px 0 0">Laisse la mention de l'IA activée, ne partage pas de données privées sans accord, et ne laisse jamais une réponse automatique faire croire qu'un achat ou une action a déjà eu lieu. Si quelqu'un écrit /stopai, l'IA s'arrête dans sa discussion et sa mémoire est effacée.</p></div>
    <a class="btn btn-primary" href="${state.session ? "#/app/qualite" : "#/inscription"}">${state.session ? "Retourner à la qualité des réponses" : "Créer un compte"}</a>
  </article>${siteFoot()}`;
}

// ---------- Démarrage ----------
sb.auth.onAuthStateChange((event, session) => {
  const had = !!state.session;
  state.session = session;
  if (!session) { state.overview = null; state.settings = null; resetVault(); }
  if (event === "PASSWORD_RECOVERY") { location.hash = "#/nouveau-mot-de-passe"; return; }
  if (event === "SIGNED_IN" && !had && (!location.hash || location.hash === "#/" || location.hash.startsWith("#/connexion") || location.hash.startsWith("#/inscription"))) {
    location.hash = "#/app/accueil";
  }
});
(async () => {
  const { data } = await sb.auth.getSession();
  state.session = data.session;
  if (location.search.includes("code=")) history.replaceState(null, "", location.pathname + (state.session ? "#/app/accueil" : location.hash));
  render();
})();
