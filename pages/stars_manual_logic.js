// Offre Stars manuelle : règles d'affichage du formulaire (sans DOM, testées dans functions/api/stars_manual_ui_test.ts).
// Le serveur revérifie TOUT (contact, photos, prix, fenêtre de 24 h) : ces règles servent seulement à guider le propriétaire.

export const MAX_MEDIA = 10;
export const MAX_STARS = 10000;
const DAY_MS = 24 * 3600 * 1000;

/** Raison pour laquelle le bouton est indisponible pour ce contact (null : disponible). */
export function manualOfferBlocked(c, settings, now = Date.now()) {
  if (!c) return "Contact introuvable";
  if (!settings?.stars_enabled && !(settings?.stars_test_tg_user_id && String(c.tg_chat_id) === String(settings.stars_test_tg_user_id)))
    return "Vente Stars fermée (mode test : seul le compte de test autorisé peut recevoir une offre)";
  if (c.do_not_contact || c.contact_status === "DO_NOT_CONTACT") return "Ce contact a demandé à ne plus être contacté";
  if (c.commercial_optout || c.contact_status === "COMMERCIAL_OPTOUT") return "Ce contact a refusé les sollicitations commerciales";
  if (c.ai_suspended && c.ai_suspended_source === "not_paid") return "Contact classé « Pas payé »";
  if (c.ai_stopped) return "Ce contact a arrêté l'assistant (/stopai)";
  const last = c.last_contact_at ? Date.parse(c.last_contact_at) : NaN;
  if (Number.isFinite(last) && now - last > DAY_MS) return "Dernier message du contact il y a plus de 24 h : Telegram Business n'autorise plus l'envoi";
  return null;
}

/** Photos payantes et actives de la bibliothèque, dans l'ordre de la bibliothèque. */
export function sellablePhotos(items) {
  return (items || []).filter((m) => m.tier === "paid" && m.active !== false && (m.kind === "photo" || m.kind === "video"));
}

/** Packs vendables : actifs, non archivés, complets (nombre de photos annoncé atteint). */
export function sellablePacks(offers, items) {
  const paid = new Set(sellablePhotos(items).map((m) => Number(m.id)));
  return (offers || []).filter((o) => o.active && !o.archived && !o.adult_only).map((o) => {
    const ids = (o.star_offer_media || []).slice().sort((a, b) => a.position - b.position).map((x) => Number(x.media_id)).filter((id) => paid.has(id));
    const need = o.required_media ?? ids.length;
    return { ...o, media_ids: ids, complete: ids.length > 0 && ids.length === need };
  });
}

/**
 * État du formulaire : ce qui sera vendu et si l'envoi est possible.
 * sel = { mode: "photo" | "pack", mediaIds: number[], packId, price, title, description }
 */
export function manualOfferDraft(sel, packs) {
  const pack = sel.mode === "pack" ? packs.find((p) => String(p.id) === String(sel.packId)) || null : null;
  const mediaIds = sel.mode === "pack" ? (pack?.media_ids || []) : (sel.mediaIds || []);
  const rawPrice = String(sel.price ?? "").trim();
  const price = rawPrice === "" ? (pack ? pack.star_count : null) : Number(rawPrice);
  const custom = !!pack && rawPrice !== "" && Number(rawPrice) !== pack.star_count;
  let error = null;
  if (sel.mode === "pack" && !pack) error = "Choisis un pack";
  else if (sel.mode === "pack" && !pack.complete) error = "Pack incomplet : il ne peut pas être vendu";
  else if (!mediaIds.length) error = "Choisis au moins une photo";
  else if (mediaIds.length > MAX_MEDIA) error = `${MAX_MEDIA} photos maximum`;
  else if (price === null || !Number.isInteger(price) || price < 1 || price > MAX_STARS) error = `Prix : nombre entier entre 1 et ${MAX_STARS} Stars`;
  else if ((sel.title || "").trim().length > 32) error = "Titre : 32 caractères maximum";
  else if ((sel.description || "").trim().length > 255) error = "Description : 255 caractères maximum";
  return {
    ok: !error, error, mediaIds, count: mediaIds.length, price, custom,
    title: (sel.title || "").trim() || pack?.title || (mediaIds.length > 1 ? `${mediaIds.length} photos exclusives` : "Photo exclusive"),
    // Corps de la requête : le pack est identifié par son id (le serveur relit ses photos), sinon les photos choisies.
    body: {
      offer_id: pack ? pack.id : null, media_ids: pack ? [] : mediaIds,
      star_count: price, title: (sel.title || "").trim() || null, description: (sel.description || "").trim() || null,
    },
  };
}

/** Identifiant unique d'une demande d'envoi : le même pour tous les clics d'une même fenêtre (anti double envoi). */
export function newRequestId(rand = () => crypto.getRandomValues(new Uint8Array(12))) {
  return "m_" + Array.from(rand(), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Étapes affichées dans l'historique d'une commande. */
export function orderTimeline(o) {
  const steps = [{ label: "Offre envoyée", at: o.created_at, tone: "" }];
  if (o.status === "offered") steps.push({ label: "Paiement en attente", at: null, tone: "warn" });
  if (o.status === "cancelled") steps.push({ label: "Annulée", at: null, tone: "" });
  if (o.paid_at) steps.push({ label: "Paiement confirmé par Telegram", at: o.paid_at, tone: "ok" });
  if (o.delivered_at) steps.push({ label: "Livraison effectuée", at: o.delivered_at, tone: "ok" });
  if (o.status === "delivery_failed") steps.push({ label: "Échec de livraison", at: null, tone: "err" });
  if (o.refunded_at || o.status === "refunded") steps.push({ label: "Remboursée", at: o.refunded_at, tone: "" });
  return steps;
}

/** Légende affichée au contact sous l'aperçu flouté : identique au serveur (functions/worker/stars.ts offerCaption). */
export function offerCaptionText(count, price) {
  return count > 1
    ? `${count} photos exclusives rien que pour les curieux 🤍\nDébloque le pack pour ${price} ⭐`
    : `Une petite photo exclusive rien que pour les curieux 🤍\nDébloque-la pour ${price} ⭐`;
}

/**
 * Disposition de l'aperçu (pixels) : une photo garde son format ; un pack devient une mosaïque carrée de 2 à 4 cases.
 * Chaque case est d'abord réduite à `cell` pixels de large : c'est ce qui détruit le détail de l'original.
 */
export function previewLayout(count, firstRatio = 0.75) {
  const W = 480;
  if (count <= 1) {
    const H = Math.round(Math.min(640, Math.max(360, W / (firstRatio || 0.75))));
    return { W, H, cell: 14, tiles: [{ x: 0, y: 0, w: W, h: H }] };
  }
  const H = 480, g = 4, half = (W - g) / 2;
  const tiles = count === 2 ? [{ x: 0, y: 0, w: half, h: H }, { x: half + g, y: 0, w: half, h: H }]
    : count === 3 ? [{ x: 0, y: 0, w: half, h: H }, { x: half + g, y: 0, w: half, h: half }, { x: half + g, y: half + g, w: half, h: half }]
    : [{ x: 0, y: 0, w: half, h: half }, { x: half + g, y: 0, w: half, h: half }, { x: 0, y: half + g, w: half, h: half }, { x: half + g, y: half + g, w: half, h: half }];
  return { W, H, cell: 10, tiles };
}
