// Administration : connexions & intégrations, paramètres, journaux & diagnostics, administration de la plateforme.
import { sb, state, q, api, fail, BRAND, MODES, tgLink, isAdmin, loadAccount, planCard } from "../core.js";
import { $, $$, esc, icon, toast, nf, fmtDate, pageHeader, statCard, emptyState, loadingState, errorState, alertBox, badge, segmented, bindSegmented, confirmDialog, dataTable, busy } from "../ui.js";

// ---------- Connexions & intégrations ----------
export async function viewConnections(main) {
  await loadAccount();
  const ov = state.overview, link = tgLink(), linked = !!ov.telegram?.telegram_user_id, admin = isAdmin();
  const st = admin ? await api("admin_status").catch((e) => ({ error: e.message })) : null;
  const wh = st?.webhook, whOk = wh && !wh.error && wh.url && wh.url.includes("/functions/v1/telegram-webhook");
  main.innerHTML = `${pageHeader("Connexions & intégrations", "Telegram Business, réseaux sociaux et configuration de la plateforme.")}
    <div class="grid-2">
      <section class="panel"><div class="panel-head"><div><h2>Telegram</h2><p>${linked ? `Lié à ${esc(ov.telegram.telegram_name ?? "")}${ov.telegram.telegram_username ? " (@" + esc(ov.telegram.telegram_username) + ")" : ""}` : "Aucun compte Telegram lié."}</p></div>
          ${badge(ov.connection?.can_reply ? "Business autorisé" : linked ? "Business non autorisé" : "Non lié", ov.connection?.can_reply ? "ok" : linked ? "warn" : "", true)}</div>
        <dl class="kv"><dt>Bot</dt><dd>${ov.bot_username ? "@" + esc(ov.bot_username) : "non configuré"}</dd>
          <dt>Chatbot Business</dt><dd>${ov.connection?.present ? (ov.connection.is_enabled ? "ajouté" : "désactivé") : "non ajouté"}</dd>
          <dt>Droit de répondre</dt><dd>${ov.connection?.can_reply ? "oui" : "non"}</dd></dl>
        <div class="form-actions start">${link && !linked ? `<a class="btn btn-primary btn-sm" href="${esc(link)}" target="_blank" rel="noopener">${icon("external")}Lier Telegram</a>` : ""}
          ${linked ? `<button type="button" class="btn-sm" id="rights">${icon("refresh")}Actualiser les droits</button><button type="button" class="btn-sm btn-danger" id="unlink">Délier</button>` : ""}</div>
        <p class="hint">Pour couper l'assistant côté Telegram : Réglages → Telegram Business → Chatbots → retirer le bot.</p></section>
      <section class="panel"><div class="panel-head"><div><h2>Instagram & Buffer</h2><p>Publication automatique de contenus.</p></div></div>
        <p class="muted">Les comptes Instagram, Buffer et la programmation des publications se gèrent dans Publications sociales. Aucune publication réelle n'est déclenchée sans activation explicite.</p>
        <a class="btn btn-sm" href="#/app/publications">${icon("share")}Ouvrir Publications sociales</a></section>
    </div>
    ${admin ? `<section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Plateforme</h2><p>Bot Telegram partagé et clés serveur. Réservé aux administrateurs.</p></div>${badge("Administrateur", "info")}</div>
      ${st?.error ? alertBox("err", "Statut indisponible : " + esc(st.error)) : `<div class="row" style="margin-bottom:14px">
        ${badge(`Bot ${st.bot_username ? "@" + st.bot_username : "non configuré"}`, st.has_token ? "ok" : "err", true)}
        ${badge(`Webhook ${whOk ? "actif" : "inactif"}`, whOk ? "ok" : "err", true)}
        ${badge(`Clé Claude ${st.has_anthropic_key ? "enregistrée" : "manquante"}`, st.has_anthropic_key ? "ok" : "err", true)}
        ${wh?.pending_update_count ? badge(`${wh.pending_update_count} mises à jour en attente`, "warn") : ""}</div>
        ${wh?.last_error_message ? alertBox("err", "Dernière erreur Telegram : " + esc(wh.last_error_message)) : ""}
        <form id="cfg-form" class="form-grid" style="margin-top:14px">
          <div class="field"><label for="tok">Token du bot Telegram</label><input id="tok" type="password" autocomplete="off" placeholder="${st.has_token ? "Enregistré, laisse vide pour le garder" : "123456:ABC…"}">
            <p class="hint">Crée le bot avec @BotFather, puis Bot Settings → Business Mode → Turn on. Envoyé une seule fois au serveur, jamais réaffiché.</p></div>
          <div class="field"><label for="akey">Clé API Anthropic</label><input id="akey" type="password" autocomplete="off" placeholder="${st.has_anthropic_key ? "Enregistrée, laisse vide pour la garder" : "sk-ant-…"}">
            <p class="hint">Testée par le serveur avant d'être enregistrée, jamais réaffichée. Moteur et modèles : <a href="#/app/ia/modele">Configuration IA</a>.</p></div>
          <div class="wide"><button class="btn-primary" type="submit">Enregistrer</button></div></form>`}</section>` : ""}`;
  $("#rights")?.addEventListener("click", (e) => busy(e.currentTarget, async () => { try { const r = await api("refresh_rights"); toast(r.can_reply ? "Le bot peut répondre" : "Le bot n'a pas encore le droit de répondre"); window.relaisRender(); } catch (err) { fail(err); } }));
  $("#unlink")?.addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Délier ce compte Telegram ?", message: "L'assistant arrêtera de répondre.", confirmLabel: "Délier", danger: true }))) return;
    try { await api("unlink_telegram"); toast("Telegram délié"); window.relaisRender(); } catch (e) { fail(e); }
  });
  $("#cfg-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const body = {};
    if ($("#tok").value.trim()) body.telegram_bot_token = $("#tok").value.trim();
    if ($("#akey").value.trim()) body.anthropic_api_key = $("#akey").value.trim();
    if (!Object.keys(body).length) return toast("Rien à enregistrer.");
    await busy(e.submitter, async () => {
      try { const r = await api("admin_save", body); $("#tok").value = ""; $("#akey").value = ""; toast(r.bot_username ? `Bot @${r.bot_username} connecté` : "Configuration enregistrée"); state.overview = null; window.relaisRender(); }
      catch (err) { fail(err); }
    });
  });
}

// ---------- Paramètres ----------
export async function viewSettings(main) {
  await loadAccount();
  const ov = state.overview;
  const plans = await q(sb.from("plans").select("*").order("sort"));
  main.innerHTML = `${pageHeader("Paramètres", "Profil, abonnement, données et sécurité du compte.")}
    <div class="grid-2">
      <section class="panel"><div class="panel-head"><div><h2>Profil</h2><p>E-mail : ${esc(ov.profile.email)}</p></div></div>
        <form id="profile-form"><div class="field"><label for="dn">Nom affiché</label><input id="dn" type="text" maxlength="60" value="${esc(ov.profile.display_name)}"></div>
          <button class="btn-primary btn-sm" type="submit">Enregistrer</button></form></section>
      <section class="panel"><div class="panel-head"><div><h2>Session</h2><p>Connecté en tant que ${esc(ov.profile.email)}.</p></div></div>
        <button type="button" class="btn-sm" id="logout">${icon("logout")}Se déconnecter</button>
        ${ov.profile.is_admin ? `<p class="hint">${badge("Administrateur", "info")} Ce compte a accès à l'administration de la plateforme.</p>` : `<details class="advanced" style="margin-top:16px"><summary>J'ai un code administrateur</summary><div class="adv-body">
          <form class="row" id="admin-form"><label class="sr-only" for="admin-code">Code administrateur</label><input id="admin-code" type="text" style="max-width:220px" placeholder="Code" autocomplete="off"><button class="btn-sm" type="submit">Valider le code</button></form></div></details>`}</section>
    </div>
    <section class="panel" style="margin-top:16px"><div class="panel-head"><div><h2>Abonnement</h2><p>Pour changer d'offre ou renouveler, contacte l'équipe ${BRAND}. ${new Date(ov.profile.period_end) < new Date() ? "Expiré le" : "Valable jusqu'au"} ${esc(fmtDate(ov.profile.period_end, false))}.</p></div></div>
      <div class="plans">${plans.map((p) => planCard(p, ov.profile.plan_id)).join("")}</div></section>
    <section class="panel" style="margin-top:16px;border-color:var(--err-line)"><div class="panel-head"><div><h2>Données et confidentialité</h2><p>Mémoires séparées par discussion, messages conservés 30 jours maximum. Un contact peut écrire /stopai pour arrêter l'IA et effacer la mémoire de sa discussion.</p></div></div>
      <div class="row"><button type="button" class="btn-sm btn-danger" id="wipe">Effacer mes données</button><button type="button" class="btn-sm btn-danger-solid" id="del-acc">Supprimer mon compte</button></div></section>`;
  $("#profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    await busy(e.submitter, async () => { try { await q(sb.from("profiles").update({ display_name: $("#dn").value.trim() }).eq("id", ov.profile.id)); toast("Profil enregistré"); state.overview = null; } catch (err) { fail(err); } });
  });
  $("#wipe").addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Effacer toutes tes données ?", message: "Discussions, consignes, exemples et liens seront effacés définitivement. Ton compte et tes réglages sont conservés.", confirmLabel: "Effacer mes données", danger: true }))) return;
    try { await api("delete_my_data"); toast("Données effacées"); state.overview = null; } catch (e) { fail(e); }
  });
  $("#del-acc").addEventListener("click", async () => {
    if (!(await confirmDialog({ title: "Supprimer définitivement ton compte ?", message: "Toutes tes données et ton accès seront supprimés. Cette action est irréversible.", confirmLabel: "Supprimer le compte", danger: true, requireText: "SUPPRIMER" }))) return;
    try { await api("delete_account"); await sb.auth.signOut(); toast("Compte supprimé"); location.hash = "#/"; } catch (e) { fail(e); }
  });
  $("#logout").addEventListener("click", async () => { await sb.auth.signOut(); location.hash = "#/"; });
  $("#admin-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      const ok = await q(sb.rpc("claim_admin", { p_code: $("#admin-code").value }));
      if (!ok) return toast("Code invalide.", true);
      toast("Tu es maintenant administrateur"); state.overview = null; location.hash = "#/app/admin";
    } catch (err) { fail(err); }
  });
}

// ---------- Journaux & diagnostics ----------
export async function viewLogs(main) {
  main.innerHTML = `${pageHeader("Journaux & diagnostics", "Échecs, refus et erreurs des 30 derniers jours. Lecture seule.")}${loadingState()}`;
  const since = new Date(Date.now() - 30 * 864e5).toISOString(), admin = isAdmin();
  const [acts, replies, orders, st] = await Promise.all([
    q(sb.from("conversation_actions").select("action,status,error,created_at,chat_id,telegram_message_id,chats(title)").in("status", ["failed", "unconfirmed", "refused"]).gte("created_at", since).order("created_at", { ascending: false }).limit(500))
      .catch(() => q(sb.from("conversation_actions").select("action,status,error,created_at,chat_id,telegram_message_id").in("status", ["failed", "unconfirmed", "refused"]).gte("created_at", since).order("created_at", { ascending: false }).limit(500)).catch(() => [])),
    q(sb.from("replies").select("id,error,created_at,chat_id,chats(title)").eq("status", "failed").gte("created_at", since).order("created_at", { ascending: false }).limit(300)).catch(() => []),
    q(sb.from("star_orders").select("id,status,error,created_at,chat_id,chats(title),star_offers(title)").gte("created_at", since).order("created_at", { ascending: false }).limit(300)).catch(() => []),
    admin ? api("admin_status").catch((e) => ({ error: e.message })) : Promise.resolve(null),
  ]);
  const rows = [
    ...acts.map((a) => ({ t: a.created_at, src: "Assistant", kind: a.status === "refused" ? (a.action === "SEND_TEXT" ? "Affirmation bloquée" : "Action refusée") : /^SEND_(FREE|PAID)/.test(a.action) ? "Échec média" : "Échec d'action", tone: a.status === "refused" ? "warn" : "err", cat: a.status === "refused" ? "refus" : "erreurs", chat: a.chat_id, title: a.chats?.title, detail: `${a.action}${a.error ? " · " + a.error : ""}` })),
    ...replies.map((r) => ({ t: r.created_at, src: "Réponse IA", kind: "Réponse non envoyée", tone: "err", cat: "erreurs", chat: r.chat_id, title: r.chats?.title, detail: r.error || "erreur inconnue" })),
    ...orders.filter((o) => o.error || o.status === "delivery_failed").map((o) => ({ t: o.created_at, src: "Paiement", kind: o.status === "delivery_failed" ? "Livraison en échec" : "Commande en erreur", tone: "err", cat: "paiements", chat: o.chat_id, title: o.chats?.title, detail: `${o.star_offers?.title || "Offre"} · ${o.error || o.status}` })),
  ].sort((a, b) => String(b.t).localeCompare(String(a.t)));
  const wh = st?.webhook, whOk = wh && !wh.error && wh.url && wh.url.includes("/functions/v1/telegram-webhook");
  const c = (k) => rows.filter((r) => k === "all" || r.cat === k).length;
  let f = "all";
  main.innerHTML = `${pageHeader("Journaux & diagnostics", "Échecs, refus et erreurs des 30 derniers jours. Lecture seule.", `<button type="button" class="btn-sm" id="refresh">${icon("refresh")}Actualiser</button>`)}
    <div class="stats-grid">
      ${statCard({ label: "Erreurs techniques", value: nf.format(c("erreurs")), tone: c("erreurs") ? "err" : "ok", ic: "alert" })}
      ${statCard({ label: "Refus et blocages", value: nf.format(c("refus")), sub: "règles de sécurité appliquées", ic: "shield" })}
      ${statCard({ label: "Incidents de paiement", value: nf.format(c("paiements")), tone: c("paiements") ? "err" : "", ic: "card" })}
      ${admin && st && !st.error ? statCard({ label: "Webhook Telegram", value: whOk ? "Actif" : "Inactif", tone: whOk ? "ok" : "err", sub: wh?.pending_update_count ? `${wh.pending_update_count} en attente` : "aucune mise à jour en attente", ic: "plug" }) : ""}
    </div>
    ${admin && wh?.last_error_message ? `<div style="margin-top:16px">${alertBox("err", `Dernière erreur du webhook Telegram${wh.last_error_date ? " (" + esc(fmtDate(new Date(wh.last_error_date * 1000).toISOString())) + ")" : ""} : ${esc(wh.last_error_message)}`)}</div>` : ""}
    <section class="card card-flush" style="margin-top:16px"><div class="filter-bar" style="padding:14px 20px 0">${segmented("log-filter", [["all", "Tout", c("all")], ["erreurs", "Erreurs", c("erreurs")], ["refus", "Refus", c("refus")], ["paiements", "Paiements", c("paiements")]], f, "Filtrer les journaux")}</div>
      <div id="log-table"></div></section>`;
  const draw = () => {
    $("#log-table").innerHTML = dataTable({ caption: "Journal", rows: rows.filter((r) => f === "all" || r.cat === f).slice(0, 200), empty: "Aucun événement sur cette période.", columns: [
      { label: "Date", render: (r) => `<span class="nowrap">${fmtDate(r.t)}</span>` },
      { label: "Source", render: (r) => esc(r.src) },
      { label: "Événement", render: (r) => badge(r.kind, r.tone) },
      { label: "Contact", render: (r) => r.chat ? `<a href="#/app/conversations" data-chat="${r.chat}">${esc(r.title || "Ouvrir")}</a>` : "—" },
      { label: "Détail", render: (r) => `<span class="small clamp-2" title="${esc(r.detail)}">${esc(r.detail)}</span>` },
    ] });
    $$("#log-table [data-chat]").forEach((a) => a.addEventListener("click", () => { state.selectedChat = Number(a.dataset.chat); }));
  };
  bindSegmented($("#log-filter"), (v) => { f = v; draw(); });
  $("#refresh").addEventListener("click", () => window.relaisRender());
  draw();
}

// ---------- Administration (administrateurs) ----------
export async function viewAdmin(main) {
  main.innerHTML = `${pageHeader("Administration", "Gestion des clients et des offres d'abonnement.")}${loadingState()}`;
  const [users, plans] = await Promise.all([q(sb.rpc("admin_list_users")), q(sb.from("plans").select("*").order("sort"))]);
  main.innerHTML = `${pageHeader("Administration", "Gestion des clients et des offres d'abonnement.")}
    <section class="card card-flush"><div class="panel-head" style="padding:16px 20px 0"><div><h2>Clients</h2><p>Attribue un abonnement et sa durée. La période et le quota repartent de zéro à l'enregistrement.</p></div>${badge(String(users.length))}</div>
      ${dataTable({ caption: "Clients", rows: users, rowAttrs: (u) => `data-id="${esc(u.id)}"`, columns: [
        { label: "Client", render: (u) => `<div class="cell-title">${esc(u.display_name ?? "")}${u.is_admin ? " " + badge("Admin", "info") : ""}</div><div class="cell-sub">${esc(u.email)}</div>` },
        { label: "Telegram", render: (u) => u.linked ? (u.telegram_username ? "@" + esc(u.telegram_username) : "Lié") : '<span class="muted">Non lié</span>' },
        { label: "Mode", render: (u) => esc(MODES[u.mode]?.label ?? u.mode ?? "") },
        { label: "Utilisé", cls: "num", render: (u) => `${nf.format(u.quota_used)} / ${nf.format(plans.find((x) => x.id === u.plan_id)?.msg_quota ?? 0)}` },
        { label: "Échéance", render: (u) => `<span class="nowrap" ${new Date(u.period_end) < new Date() ? 'style="color:var(--err)"' : ""}>${fmtDate(u.period_end, false)}</span>` },
        { label: "Abonnement", render: (u) => `<label class="sr-only" for="plan-${esc(u.id)}">Abonnement</label><select id="plan-${esc(u.id)}" data-f="plan" style="min-width:120px">${plans.map((x) => `<option value="${x.id}" ${x.id === u.plan_id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>` },
        { label: "Durée", render: (u) => `<label class="sr-only" for="days-${esc(u.id)}">Durée</label><select id="days-${esc(u.id)}" data-f="days" style="min-width:100px"><option value="7">7 jours</option><option value="30" selected>30 jours</option><option value="90">90 jours</option><option value="365">1 an</option></select>` },
        { label: "", render: () => `<button type="button" class="btn-sm" data-act="save">Appliquer</button>` },
      ] })}</section>
    <section class="card card-flush" style="margin-top:16px"><div class="panel-head" style="padding:16px 20px 0"><div><h2>Offres d'abonnement</h2><p>Quotas, prix affichés et fonctions incluses.</p></div></div>
      ${dataTable({ caption: "Offres d'abonnement", rows: plans, rowAttrs: (p) => `data-plan="${esc(p.id)}"`, columns: [
        { label: "Offre", render: (p) => `<label class="sr-only" for="pn-${esc(p.id)}">Nom</label><input id="pn-${esc(p.id)}" type="text" data-f="name" value="${esc(p.name)}" style="min-width:120px">` },
        { label: "Quota", render: (p) => `<label class="sr-only" for="pq-${esc(p.id)}">Quota</label><input id="pq-${esc(p.id)}" type="number" data-f="msg_quota" value="${p.msg_quota}" min="0" style="width:100px">` },
        { label: "Prix affiché", render: (p) => `<label class="sr-only" for="pp-${esc(p.id)}">Prix affiché</label><input id="pp-${esc(p.id)}" type="text" data-f="price_label" value="${esc(p.price_label ?? "")}" style="min-width:130px">` },
        { label: "Apprentissage", render: (p) => `<label class="switch"><input type="checkbox" data-f="learning" ${p.learning ? "checked" : ""}><span class="track"></span><span class="sr-only">Apprentissage</span></label>` },
        { label: "Liens de vente", render: (p) => `<label class="switch"><input type="checkbox" data-f="buy" ${p.buy ? "checked" : ""}><span class="track"></span><span class="sr-only">Liens de vente</span></label>` },
        { label: "", render: () => `<button type="button" class="btn-sm" data-act="save-plan">Enregistrer</button>` },
      ] })}</section>`;
  $$("tr[data-id]").forEach((tr) => $("[data-act=save]", tr).addEventListener("click", async (e) => {
    const u = users.find((x) => String(x.id) === tr.dataset.id);
    const planName = $("[data-f=plan]", tr).selectedOptions[0]?.textContent;
    if (!(await confirmDialog({ title: "Appliquer cet abonnement ?", message: `${u?.email ?? "Ce client"} : ${planName}, ${$("[data-f=days]", tr).selectedOptions[0]?.textContent}. La période et le quota repartent de zéro.`, confirmLabel: "Appliquer" }))) return;
    await busy(e.target, async () => {
      try { await q(sb.rpc("admin_set_plan", { p_user: tr.dataset.id, p_plan: $("[data-f=plan]", tr).value, p_days: Number($("[data-f=days]", tr).value) })); toast("Abonnement appliqué"); window.relaisRender(); }
      catch (err) { fail(err); }
    });
  }));
  $$("tr[data-plan]").forEach((tr) => $("[data-act=save-plan]", tr).addEventListener("click", (e) => busy(e.target, async () => {
    try {
      await q(sb.from("plans").update({ name: $("[data-f=name]", tr).value.trim(), msg_quota: Number($("[data-f=msg_quota]", tr).value) || 0,
        price_label: $("[data-f=price_label]", tr).value.trim(), learning: $("[data-f=learning]", tr).checked, buy: $("[data-f=buy]", tr).checked }).eq("id", tr.dataset.plan));
      toast("Offre enregistrée");
    } catch (err) { fail(err); }
  })));
}
