// Vue d'ensemble : état du compte, alertes, brouillons à valider, mise en route.
import { sb, state, q, api, fail, MODES, DELAYS, tgLink, PAID_STATUSES } from "../core.js";
import { $, $$, esc, icon, toast, nf, fmtDate, pageHeader, statCard, emptyState, alertBox, badge, busy } from "../ui.js";

export async function viewOverview(main) {
  const ov = state.overview, s = state.settings;
  const plan = ov.plan, used = ov.quota_used ?? 0, quota = plan?.msg_quota ?? 0;
  const pct = quota ? Math.min(100, Math.round((used / quota) * 100)) : 0;
  const expired = new Date(ov.profile.period_end) < new Date();
  const linked = !!ov.telegram?.telegram_user_id;
  const connected = !!ov.connection?.present && ov.connection?.is_enabled;
  const canReply = connected && ov.connection?.can_reply;
  const link = tgLink();
  const since30 = new Date(Date.now() - 30 * 864e5).toISOString();
  const [drafts, unread, orders] = await Promise.all([
    q(sb.from("replies").select("id, draft_text, created_at, chat_id, chats(title)").eq("status", "draft").order("created_at", { ascending: false }).limit(20)),
    q(sb.from("chats").select("id,unread").gt("unread", 0).limit(500)).catch(() => []),
    q(sb.from("star_orders").select("status,star_count").gte("created_at", since30).limit(1000)).catch(() => []),
  ]);
  const unreadChats = unread.length;
  const paid = orders.filter((o) => PAID_STATUSES.includes(o.status));
  const stars = paid.reduce((a, o) => a + (Number(o.star_count) || 0), 0);
  const delay = DELAYS.find((d) => d[0] === s.delay_min_s && d[1] === s.delay_max_s)?.[2] ?? "personnalisé";
  const ready = linked && connected && canReply && s.mode !== "observation";

  const alerts = [];
  if (s.ai_paused_reason) alerts.push(alertBox("err", `<strong>IA suspendue :</strong> ${esc(s.ai_paused_reason)}. <a href="#/app/ia/modele">Voir la configuration IA</a>`));
  if (expired) alerts.push(alertBox("err", `<strong>Abonnement expiré</strong> depuis le ${esc(fmtDate(ov.profile.period_end, false))}. <a href="#/app/parametres">Voir les abonnements</a>`));
  if (state.counts.handoff) alerts.push(alertBox("warn", `<strong>${state.counts.handoff} discussion${state.counts.handoff > 1 ? "s" : ""}</strong> attend${state.counts.handoff > 1 ? "ent" : ""} une intervention humaine. <a href="#/app/conversations/intervention">Ouvrir</a>`, "hand"));
  if (state.counts.errors) alerts.push(alertBox("warn", `<strong>${state.counts.errors} réponse${state.counts.errors > 1 ? "s" : ""} en échec</strong> ces dernières 24 h. <a href="#/app/journaux">Voir les journaux</a>`));
  if (pct >= 90 && !expired) alerts.push(alertBox("warn", `Quota de réponses presque atteint (${pct} %).`));

  main.innerHTML = `${pageHeader(`Bonjour ${ov.profile.display_name ?? ""}`.trim(), "Voici où en est ton assistant.", `<button type="button" class="btn-sm" id="refresh">${icon("refresh")}Actualiser</button>`)}
  ${alerts.length ? `<div class="stack-sm" style="margin-bottom:16px">${alerts.join("")}</div>` : ""}
  <div class="stats-grid">
    <a class="stat" href="#/app/parametres"><span class="label">${icon("card")}Réponses IA · ${esc(plan?.name ?? "")}</span>
      <span class="value">${nf.format(used)} <span class="muted" style="font-size:13px;font-weight:500">/ ${nf.format(quota)}</span></span>
      <div class="meter" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100" aria-label="Quota utilisé"><div style="width:${pct}%"></div></div>
      <span class="sub">${expired ? "Expiré le" : "Jusqu'au"} ${esc(fmtDate(ov.profile.period_end, false))}</span></a>
    ${statCard({ label: "Mode de réponse", value: MODES[s.mode].label, sub: `Délai ${delay}`, href: "#/app/ia/comportement", ic: "robot" })}
    ${statCard({ label: "Brouillons à valider", value: nf.format(drafts.length), tone: drafts.length ? "warn" : "", sub: drafts.length ? "Voir ci-dessous" : "Rien en attente", ic: "edit" })}
    ${statCard({ label: "Discussions non lues", value: nf.format(unreadChats), href: "#/app/conversations/non-lues", ic: "chat" })}
    ${statCard({ label: "Ventes confirmées (30 j)", value: `${nf.format(paid.length)}`, sub: `${nf.format(stars)} ⭐ reçues · confirmées par Telegram`, href: "#/app/offres", ic: "star", tone: paid.length ? "ok" : "" })}
  </div>
  <div class="grid-2" style="margin-top:16px">
    <section class="panel" aria-labelledby="drafts-title">
      <div class="panel-head"><div><h2 id="drafts-title">Brouillons à valider</h2><p>Modifie le texte si besoin avant de l'envoyer. Tu peux aussi valider depuis Telegram.</p></div>${badge(String(drafts.length), drafts.length ? "warn" : "")}</div>
      <div id="drafts">${drafts.length ? drafts.map((d) => `<div class="draft" data-id="${d.id}">
          <div class="row" style="justify-content:space-between"><strong>${esc(d.chats?.title ?? "Contact")}</strong><span class="small muted">${fmtDate(d.created_at)}</span></div>
          <label class="sr-only" for="draft-${d.id}">Texte du brouillon</label><textarea id="draft-${d.id}" rows="3">${esc(d.draft_text)}</textarea>
          <div class="row"><button type="button" class="btn-primary btn-sm" data-act="send">${icon("send")}Envoyer</button><button type="button" class="btn-ghost btn-sm" data-act="discard">Ignorer</button>
            <a class="btn btn-ghost btn-sm" href="#/app/conversations" data-chat="${d.chat_id}">Voir la discussion</a></div></div>`).join("")
        : emptyState("Aucun brouillon en attente", "En mode Validation, les réponses préparées apparaîtront ici.", "", "checkCircle")}</div>
    </section>
    <section class="panel" aria-labelledby="setup-title">
      <div class="panel-head"><div><h2 id="setup-title">${ready ? "Assistant opérationnel" : "Mise en route"}</h2><p>${ready ? "Telegram est connecté et l'assistant peut répondre." : "Quatre étapes pour que l'assistant puisse répondre."}</p></div>
        ${ready ? badge("Tout est prêt", "ok", true) : ""}</div>
      <ol class="checklist">
        <li class="${linked ? "done" : ""}"><div><strong>Lier ton compte Telegram</strong>
          <p>${linked ? `Lié à ${esc(ov.telegram.telegram_name ?? "")}${ov.telegram.telegram_username ? " (@" + esc(ov.telegram.telegram_username) + ")" : ""}.` : link ? "Ouvre le bot et appuie sur Démarrer : ton compte se lie automatiquement." : "Le bot n'est pas encore configuré par l'administrateur."}</p></div>
          ${link && !linked ? `<a class="btn btn-primary btn-sm" href="${esc(link)}" target="_blank" rel="noopener">Lier Telegram</a>` : "<span></span>"}</li>
        <li class="${connected ? "done" : ""}"><div><strong>Ajouter le bot dans Telegram Business</strong>
          <p>Réglages → Telegram Business → Chatbots, puis saisis ${ov.bot_username ? "@" + esc(ov.bot_username) : "le nom du bot"}. Nécessite Telegram Premium.</p></div>
          ${linked ? `<button type="button" class="btn-sm" id="rights">Actualiser les droits</button>` : "<span></span>"}</li>
        <li class="${canReply ? "done" : ""}"><div><strong>Autoriser les réponses</strong>
          <p>${connected && !canReply ? "Le bot est ajouté mais ne peut pas répondre : active « Répondre aux messages » dans ses réglages." : "Dans les réglages du chatbot, coche l'autorisation de répondre aux messages."}</p></div><span></span></li>
        <li class="${s.mode !== "observation" ? "done" : ""}"><div><strong>Choisir un mode de réponse</strong>
          <p>Commence en validation pour vérifier le ton avant de passer en automatique.</p></div>
          <a class="btn btn-sm" href="#/app/ia/comportement">Choisir</a></li>
      </ol>
    </section>
  </div>`;

  $("#refresh").addEventListener("click", () => window.relaisRender());
  $("#rights")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    try { const r = await api("refresh_rights"); toast(r.can_reply ? "Droits à jour : le bot peut répondre" : "Le bot n'a pas encore le droit de répondre"); window.relaisRender(); }
    catch (err) { fail(err); }
  }));
  $$(".draft").forEach((el) => {
    const id = Number(el.dataset.id);
    $("[data-act=send]", el).addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
      try { await api("send_draft", { reply_id: id, text: $("textarea", el).value }); toast("Brouillon envoyé"); state.overview = null; window.relaisRender(); }
      catch (e) { fail(e); }
    }));
    $("[data-act=discard]", el).addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
      try { await api("discard_draft", { reply_id: id }); toast("Brouillon ignoré"); el.remove(); state.overview = null; }
      catch (e) { fail(e); }
    }));
    $("[data-chat]", el).addEventListener("click", (e) => { state.selectedChat = Number(e.currentTarget.dataset.chat); });
  });
}
