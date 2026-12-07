// Fenêtre « Envoyer une offre Stars ⭐ » : le propriétaire choisit une photo payante ou un pack, fixe le prix et envoie
// lui-même l'offre dans CETTE discussion. Aucun appel IA. Le serveur revérifie tout et réutilise le même système de
// commandes, de paiement (lien de facture du bot) et de livraison que la vente automatique.
import { sb, q, api, fail, mediaCatalogCall } from "../core.js";
import { $, $$, esc, icon, toast, modal, alertBox, badge } from "../ui.js";
import { MAX_MEDIA, MAX_STARS, manualOfferDraft, newRequestId, sellablePacks, sellablePhotos } from "./stars_manual_logic.js";
import { ensureStarsPreview, telegramPreviewMock } from "./stars_preview.js";

const PACK_COLS = "id,title,description,star_count,delivery,active,archived,adult_only,required_media,star_offer_media(media_id,position)";

export async function openManualStarsOffer(c, onSent) {
  const { el, close } = modal({
    title: "Envoyer une offre Stars ⭐", sub: `À ${c.title || "ce contact"} uniquement`, size: "lg",
    body: `<div id="mso-body"><p class="muted">Chargement de ta bibliothèque…</p></div>`,
    foot: `<button type="button" data-close>Annuler</button><button type="button" class="btn-primary" id="mso-next" disabled>Vérifier l'offre</button>`,
  });
  let items = [], packs = [];
  try {
    const [cat, offers] = await Promise.all([mediaCatalogCall({ action: "list" }), q(sb.from("star_offers").select(PACK_COLS).order("star_count"))]);
    items = sellablePhotos(cat.items); packs = sellablePacks(offers, cat.items);
  } catch (e) { $("#mso-body", el).innerHTML = alertBox("err", `Bibliothèque indisponible : ${esc(e.message)}`); return; }
  if (!document.contains(el)) return;

  // Un identifiant par fenêtre : un double clic ou une nouvelle tentative ne crée jamais une seconde commande.
  const requestId = newRequestId();
  const sel = { mode: packs.some((p) => p.complete) ? "pack" : "photo", mediaIds: [], packId: packs.find((p) => p.complete)?.id ?? "", price: "", title: "", description: "" };
  const byId = new Map(items.map((m) => [Number(m.id), m]));
  const thumb = (m, checked) => `<label class="mso-thumb${checked ? " on" : ""}">
      <input type="checkbox" value="${m.id}" ${checked ? "checked" : ""} ${sel.mode === "pack" ? "disabled" : ""} aria-label="Photo ${m.id}">
      ${m.url ? `<img src="${esc(m.url)}" alt="" loading="lazy">` : `<span class="muted small">Aperçu indisponible</span>`}
      <span class="mso-num">#${m.id}</span></label>`;

  const draw = () => {
    const d = manualOfferDraft(sel, packs);
    const pack = packs.find((p) => String(p.id) === String(sel.packId));
    $("#mso-body", el).innerHTML = `
      <div class="segmented" role="group" aria-label="Type d'offre">
        <button type="button" aria-pressed="${sel.mode === "photo"}" data-mode="photo">Photo(s) de la bibliothèque</button>
        <button type="button" aria-pressed="${sel.mode === "pack"}" data-mode="pack">Pack existant</button></div>
      ${sel.mode === "pack" ? `
        <div class="field"><label for="mso-pack">Pack</label>
          <select id="mso-pack">${packs.length ? packs.map((p) => `<option value="${p.id}" ${String(p.id) === String(sel.packId) ? "selected" : ""} ${p.complete ? "" : "disabled"}>${esc(p.title)} — ${p.star_count} ⭐ · ${p.media_ids.length} photo(s)${p.complete ? "" : " (incomplet)"}</option>`).join("") : `<option value="">Aucun pack actif</option>`}</select></div>`
      : `<p class="small muted" style="margin:0">Photos payantes uniquement (${MAX_MEDIA} maximum). Une photo gratuite n'est jamais mise en vente.</p>`}
      <div class="mso-grid" role="group" aria-label="Photos">${(sel.mode === "pack" ? (pack?.media_ids || []).map((id) => byId.get(id)).filter(Boolean) : items)
        .map((m) => thumb(m, d.mediaIds.includes(Number(m.id)))).join("") || `<p class="muted">Aucune photo payante active dans ta bibliothèque.</p>`}</div>
      <button type="button" class="btn-sm" id="mso-reveal" aria-pressed="false">${icon("eye")}Afficher les aperçus</button>
      <div class="grid-2" style="gap:10px">
        <div class="field"><label for="mso-price">Prix en Stars ${pack ? `<span class="muted">(prix du pack : ${pack.star_count} ⭐)</span>` : ""}</label>
          <input id="mso-price" type="number" inputmode="numeric" min="1" max="${MAX_STARS}" step="1" placeholder="${pack ? pack.star_count : "ex. 35"}" value="${esc(sel.price)}"></div>
        <div class="field"><label for="mso-title">Titre affiché <span class="muted">(facultatif, 32 max)</span></label>
          <input id="mso-title" maxlength="32" placeholder="${esc(pack?.title || "Photo exclusive")}" value="${esc(sel.title)}"></div></div>
      <div class="field"><label for="mso-desc">Description <span class="muted">(facultative, 255 max)</span></label>
        <textarea id="mso-desc" maxlength="255" rows="2" placeholder="${esc(pack?.description || "Photo exclusive, envoyée ici dès que Telegram confirme le paiement.")}">${esc(sel.description)}</textarea></div>
      <div class="mso-summary" role="status">${d.ok
        ? `<strong>${esc(d.title)}</strong> · ${d.count} photo${d.count > 1 ? "s" : ""} · <strong>${d.price} ⭐</strong>${d.custom ? ` ${badge("prix personnalisé", "info")}` : ""}`
        : `<span style="color:var(--err)">${esc(d.error)}</span>`}</div>`;
    $("#mso-next", el).disabled = !d.ok;
    $$("[data-mode]", el).forEach((b) => b.addEventListener("click", () => { sel.mode = b.dataset.mode; draw(); }));
    $("#mso-pack", el)?.addEventListener("change", (e) => { sel.packId = e.target.value; sel.price = ""; draw(); });
    $$(".mso-thumb input", el).forEach((cb) => cb.addEventListener("change", () => {
      const id = Number(cb.value);
      sel.mediaIds = cb.checked ? [...sel.mediaIds, id].slice(0, MAX_MEDIA) : sel.mediaIds.filter((x) => x !== id);
      draw();
    }));
    $("#mso-reveal", el).addEventListener("click", (e) => { const on = el.classList.toggle("mso-revealed"); e.currentTarget.setAttribute("aria-pressed", String(on)); });
    for (const [id, key] of [["#mso-price", "price"], ["#mso-title", "title"], ["#mso-desc", "description"]]) {
      // Mise à jour du résumé sans redessiner (le champ garde le focus et le curseur sur mobile).
      $(id, el).addEventListener("input", (e) => {
        sel[key] = e.target.value; const dd = manualOfferDraft(sel, packs);
        $(".mso-summary", el).innerHTML = dd.ok ? `<strong>${esc(dd.title)}</strong> · ${dd.count} photo${dd.count > 1 ? "s" : ""} · <strong>${dd.price} ⭐</strong>${dd.custom ? ` ${badge("prix personnalisé", "info")}` : ""}` : `<span style="color:var(--err)">${esc(dd.error)}</span>`;
        $("#mso-next", el).disabled = !dd.ok;
      });
    }
  };
  draw();

  // Étape 2 : récapitulatif et confirmation explicite. Rien ne part avant ce clic.
  $("#mso-next", el).addEventListener("click", () => {
    const d = manualOfferDraft(sel, packs);
    if (!d.ok) return;
    $("#mso-body", el).innerHTML = `<div class="mso-recap"><div><p class="small muted" style="margin:0 0 6px">Ce que verra le contact</p>
        <div id="mso-mock"><p class="muted small">Préparation de l'aperçu flouté…</p></div></div><div>
      ${alertBox("info", `Seul un aperçu flouté part maintenant. Les vraies photos restent chez toi : elles ne partent qu'après la confirmation officielle du paiement par Telegram.`)}
      <dl class="kv"><dt>Destinataire</dt><dd>${esc(c.title || "ce contact")}</dd><dt>Produit</dt><dd>${esc(d.title)}</dd>
        <dt>Photos</dt><dd>${d.count}</dd><dt>Prix</dt><dd><strong>${d.price} ⭐</strong>${d.custom ? " (personnalisé)" : ""}</dd></dl>
      <p class="small muted" style="margin:0">L'assistant se met en pause dans cette discussion, comme quand tu réponds toi-même. Aucune relance automatique.</p></div></div>`;
    const foot = $(".dialog-foot", el);
    foot.innerHTML = `<button type="button" id="mso-back">Modifier</button><button type="button" class="btn-primary" id="mso-send" disabled>${icon("send")}Confirmer l'envoi</button>`;
    // Aperçu flouté préparé AVANT l'envoi (réutilisé s'il existe). En cas d'échec, l'offre part sans image.
    const urlById = new Map(items.map((m) => [Number(m.id), m.url]));
    ensureStarsPreview(d.mediaIds, urlById)
      .then((url) => { if (document.contains(el)) $("#mso-mock", el).innerHTML = telegramPreviewMock(url, d.count, d.price); })
      .catch(() => { if (document.contains(el)) $("#mso-mock", el).innerHTML = telegramPreviewMock(null, d.count, d.price); })
      .finally(() => { const b = $("#mso-send", el); if (b) b.disabled = false; });
    // Retour : la fenêtre est rouverte (rien n'a été envoyé ; une nouvelle demande aura son propre identifiant).
    $("#mso-back", el).addEventListener("click", () => { close(); openManualStarsOffer(c, onSent); });
    let sending = false;
    $("#mso-send", el).addEventListener("click", async (ev) => {
      if (sending) return; // double clic : un seul appel ; le serveur protège aussi par l'identifiant de demande
      sending = true; const btn = ev.currentTarget; btn.disabled = true; btn.textContent = "Envoi…";
      try {
        const r = await api("stars_manual_offer", { chat_id: c.id, request_id: requestId, confirmed: true, ...d.body });
        toast(r.duplicate ? "Offre déjà envoyée (aucun second envoi)" : `Offre envoyée : ${d.price} ⭐, paiement en attente`);
        close(); onSent?.();
      } catch (e) { fail(e); sending = false; btn.disabled = false; btn.innerHTML = `${icon("send")}Confirmer l'envoi`; }
    });
  });
}
