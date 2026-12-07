// Relais IA V6 — offre Stars envoyée MANUELLEMENT par le propriétaire depuis le tableau de bord.
// Même système que la vente automatique : commande star_orders, lien de facture créé AU NOM DU BOT
// (pré-validation + successful_payment reçus par le bot), livraison automatique après confirmation Telegram,
// mêmes protections contre les doublons, mêmes statistiques. Aucun appel IA : rien ici ne dépend du modèle.
//
// Pourquoi le lien de facture (createInvoiceLink + sendMessage) et jamais sendPaidMedia pour une vente manuelle :
// envoyé via la connexion Business, un média payant ne produit aucune mise à jour ni transaction pour le bot
// (test réel du 6 déc. 2026) : la vente ne serait ni vérifiable, ni comptée, ni remboursable depuis le tableau de bord.
// Avec la facture du bot : paiement confirmé par Telegram, identifiant de paiement unique, remboursement possible.
//
// Tout est injecté : les tests utilisent des simulations, aucun message ni paiement réel.
import { offerSellable, presentStarsOffer, type PresentDeps, type StarOffer } from "./stars.ts";

export const MANUAL_MAX_MEDIA = 10;
export const MANUAL_MAX_STARS = 10000;
/** Telegram Business : le bot ne peut écrire que dans les discussions ayant reçu un message dans les dernières 24 h. */
export const BUSINESS_REPLY_WINDOW_MS = 24 * 3600 * 1000;
const DEFAULT_TITLE = "Photo exclusive";
const DEFAULT_DESCRIPTION = "Photo exclusive, envoyée ici dès que Telegram confirme le paiement.";

export type ManualMedia = { id: number; ref: string; kind: "photo" | "video"; tier: string; active: boolean };
export type ManualChat = {
  id: number; tg_chat_id: number; title?: string | null;
  do_not_contact?: boolean | null; commercial_optout?: boolean | null; contact_status?: string | null;
  ai_suspended?: boolean | null; ai_suspended_source?: string | null; ai_stopped?: boolean | null;
};
export type ManualContext = {
  starsEnabled: boolean;
  testTgId: number | null;
  chat: ManualChat | null;
  connection: { id: string; canReply: boolean } | null;
  /** Pack choisi (null : photos choisies une à une dans la bibliothèque). */
  offer: StarOffer | null;
  /** Photos demandées, lues dans la bibliothèque du propriétaire uniquement (une photo d'un autre compte est absente). */
  media: ManualMedia[];
  lastContactAt: string | null;
  declinedOfferIds: number[];
  /** Rappel des conditions de vente (même texte que pour les offres automatiques). */
  termsLine?: string | null;
  now: number;
};
export type ManualInput = {
  requestId: string;
  confirmed: boolean;
  offerId: number | null;
  mediaIds: number[];
  starCount: number | null;
  title?: string | null;
  description?: string | null;
};

/** Contrôle du formulaire avant toute lecture en base. null = valide. */
export function manualInputError(i: ManualInput): string | null {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(i.requestId ?? ""))) return "Identifiant de demande invalide";
  if (i.confirmed !== true) return "Confirmation requise avant l'envoi";
  if (i.offerId === null && !i.mediaIds.length) return "Choisis une photo ou un pack";
  if (i.offerId === null && i.mediaIds.length > MANUAL_MAX_MEDIA) return `${MANUAL_MAX_MEDIA} photos maximum par offre`;
  if (new Set(i.mediaIds).size !== i.mediaIds.length) return "Photo sélectionnée deux fois";
  if (i.starCount !== null && (!Number.isInteger(i.starCount) || i.starCount < 1 || i.starCount > MANUAL_MAX_STARS)) return `Prix invalide : entre 1 et ${MANUAL_MAX_STARS} Stars`;
  if (i.offerId === null && i.starCount === null) return "Indique un prix en Stars";
  if (i.title && i.title.trim().length > 32) return "Titre : 32 caractères maximum (limite Telegram)";
  if (i.description && i.description.trim().length > 255) return "Description : 255 caractères maximum (limite Telegram)";
  return null;
}

const REFUSED_STATUS: Record<string, string> = {
  DO_NOT_CONTACT: "Ce contact a demandé à ne plus être contacté",
  COMMERCIAL_OPTOUT: "Ce contact a refusé les sollicitations commerciales",
};

/** Le contact peut-il recevoir une offre manuelle ? null = oui ; sinon la raison, affichée telle quelle. */
export function manualOfferRefusal(c: ManualContext, i: ManualInput): string | null {
  if (!c.chat) return "Contact introuvable";
  if (!c.starsEnabled && !(c.testTgId && Number(c.chat.tg_chat_id) === Number(c.testTgId)))
    return "Vente Stars fermée : seul le compte de test autorisé peut recevoir une offre";
  if (c.chat.do_not_contact) return REFUSED_STATUS.DO_NOT_CONTACT;
  if (c.chat.commercial_optout) return REFUSED_STATUS.COMMERCIAL_OPTOUT;
  if (REFUSED_STATUS[String(c.chat.contact_status ?? "")]) return REFUSED_STATUS[String(c.chat.contact_status)];
  if (c.chat.ai_suspended && c.chat.ai_suspended_source === "not_paid") return "Contact classé « Pas payé » : aucune offre";
  if (c.chat.ai_stopped) return "Ce contact a arrêté l'assistant (/stopai) : aucune offre";
  if (i.offerId !== null && c.declinedOfferIds.includes(i.offerId)) return "Ce contact a déjà refusé ce pack";
  if (!c.connection) return "Telegram Business non connecté";
  if (!c.connection.canReply) return "Telegram Business : le bot n'a pas le droit de répondre";
  const last = c.lastContactAt ? Date.parse(c.lastContactAt) : NaN;
  if (!Number.isFinite(last) || c.now - last > BUSINESS_REPLY_WINDOW_MS)
    return "Le contact n'a pas écrit depuis plus de 24 h : Telegram Business n'autorise l'envoi que dans les 24 h qui suivent son dernier message";
  if (i.offerId !== null) {
    if (!c.offer) return "Pack introuvable";
    return null;
  }
  for (const id of i.mediaIds) {
    const m = c.media.find((x) => x.id === id);
    if (!m) return "Photo introuvable dans ta bibliothèque";
    if (m.tier !== "paid") return "Seules les photos payantes peuvent être vendues (une photo gratuite n'est jamais mise en vente)";
    if (!m.active) return "Photo désactivée dans la bibliothèque";
  }
  return null;
}

/**
 * Ce qui sera réellement vendu : une copie figée (titre, description, photos, prix).
 * Toujours livré par lien de facture du bot, même si le pack était configuré en « média payant ».
 */
export function buildManualOffer(c: ManualContext, i: ManualInput): StarOffer {
  const pack = i.offerId !== null ? c.offer : null;
  const media = pack ? pack.media : i.mediaIds.map((id) => c.media.find((m) => m.id === id)!).map((m) => ({ id: m.id, ref: m.ref, kind: m.kind }));
  return {
    id: pack?.id ?? 0,
    title: (i.title?.trim() || pack?.title || (media.length > 1 ? `${media.length} photos exclusives` : DEFAULT_TITLE)).slice(0, 32),
    description: (i.description?.trim() || pack?.description || (media.length > 1 ? `${media.length} photos exclusives, envoyées ici dès que Telegram confirme le paiement.` : DEFAULT_DESCRIPTION)).slice(0, 255),
    star_count: i.starCount ?? pack!.star_count,
    delivery: "invoice_link",
    active: pack ? pack.active : true,
    adult_only: pack?.adult_only ?? false,
    media,
    required_media: pack?.required_media,
  };
}

export type ManualOrderFields = { source: "manual"; title: string; description: string; media_ids: number[]; request_id: string; star_count: number };
export type ManualDeps = {
  loadContext(i: ManualInput): Promise<ManualContext>;
  /** Commande déjà créée pour cette demande (double clic, nouvelle tentative réseau). */
  findByRequest(requestId: string): Promise<{ id: string; status: string; tg_message_id: number | null; star_count: number } | null>;
  /** Comme pour une vente automatique, mais la commande garde la copie de ce qui est vendu. */
  present: Omit<PresentDeps, "openOrder" | "connectionId" | "tgChatId"> & {
    openOrder(offer: StarOffer, payload: string, fields: ManualOrderFields): ReturnType<PresentDeps["openOrder"]>;
  };
  /** Après l'envoi : message du propriétaire enregistré, IA en pause, réponses IA en attente annulées, statistiques. */
  afterSent(r: { orderId: string; messageId: number; text: string; offer: StarOffer; chat: ManualChat }): Promise<void>;
};
export type ManualResult =
  | { ok: true; duplicate: boolean; order_id: string; telegram_message_id: number | null; star_count: number; text?: string; media_count?: number }
  | { ok: false; status: number; error: string };

export async function sendManualOffer(d: ManualDeps, i: ManualInput): Promise<ManualResult> {
  const bad = manualInputError(i);
  if (bad) return { ok: false, status: 400, error: bad };
  // Double clic : la même demande renvoie la commande déjà créée, sans rien envoyer de nouveau.
  const prev = await d.findByRequest(i.requestId);
  if (prev) return { ok: true, duplicate: true, order_id: prev.id, telegram_message_id: prev.tg_message_id, star_count: prev.star_count };
  const c = await d.loadContext(i);
  const refusal = manualOfferRefusal(c, i);
  if (refusal) return { ok: false, status: refusal.startsWith("Contact introuvable") || refusal.endsWith("introuvable") ? 404 : 409, error: refusal };
  const offer = buildManualOffer(c, i);
  const unsellable = offerSellable(offer);
  if (unsellable) return { ok: false, status: 409, error: unsellable };
  const fields: ManualOrderFields = { source: "manual", title: offer.title, description: offer.description, media_ids: offer.media.map((m) => m.id), request_id: i.requestId, star_count: offer.star_count };
  const r = await presentStarsOffer({
    ...d.present, connectionId: c.connection!.id, tgChatId: c.chat!.tg_chat_id,
    openOrder: (o, payload) => d.present.openOrder(o, payload, fields),
  }, offer, c.termsLine ?? null);
  if (!r.ok) {
    if (r.alreadyOpen) {
      // Course entre deux clics : l'autre a créé la commande ; sinon la même sélection attend déjà son paiement.
      const again = await d.findByRequest(i.requestId);
      if (again) return { ok: true, duplicate: true, order_id: again.id, telegram_message_id: again.tg_message_id, star_count: again.star_count };
      return { ok: false, status: 409, error: "Cette offre a déjà été envoyée à ce contact et attend son paiement : aucun second envoi" };
    }
    return { ok: false, status: 502, error: "Envoi Telegram échoué (aucune commande ouverte) : " + r.reason.slice(0, 200) };
  }
  await d.afterSent({ orderId: r.orderId, messageId: r.messageId, text: r.text, offer, chat: c.chat! });
  return { ok: true, duplicate: false, order_id: r.orderId, telegram_message_id: r.messageId, star_count: offer.star_count, text: r.text, media_count: offer.media.length };
}

/**
 * Photos à livrer pour une commande : la copie figée d'une vente manuelle, sinon les photos actuelles du pack.
 * Une photo vendue qui n'existe plus (ou désactivée) → null : jamais de livraison partielle présentée comme complète
 * (la pré-validation refuse alors le paiement ; après paiement, la livraison échoue et le propriétaire est alerté).
 */
export function orderMedia<M extends { id: number; active?: boolean }>(snapshotIds: number[] | null | undefined, snapshotMedia: M[], packMedia: M[]): M[] | null {
  if (!snapshotIds?.length) return packMedia;
  const out: M[] = [];
  for (const id of snapshotIds) {
    const m = snapshotMedia.find((x) => x.id === id);
    if (!m || m.active === false) return null;
    out.push(m);
  }
  return out;
}
