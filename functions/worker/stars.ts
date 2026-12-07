// Relais IA V4 — paiements Telegram Stars (XTR).
// Architecture (Bot API 10.5, vérifiée le 4 déc. 2026) :
// - Les discussions passent par Telegram Business (business_connection_id).
// - sendPaidMedia accepte business_connection_id : le média reste flouté par Telegram jusqu'au paiement.
//   C'est Telegram qui débloque : aucun contenu n'est livré avant paiement, par construction.
//   L'achat est signalé par la mise à jour purchased_paid_media (avec notre payload).
// - sendInvoice n'accepte PAS business_connection_id : pour un pack livré après paiement, on crée un lien
//   createInvoiceLink (XTR) AU NOM DU BOT, envoyé dans la discussion ; la livraison n'a lieu qu'après successful_payment.
// - Test réel du 6 déc. 2026 : un média payant envoyé via la connexion Business n'a produit aucune mise à jour
//   pour le bot ni aucune transaction du bot ; la vente n'est donc pas vérifiable par le serveur. Le lien de facture
//   du bot est la seule livraison dont le paiement est confirmé par Telegram au bot.
// - Aucune logique ici ne crédite, ne débloque ni ne livre sur une simple déclaration du contact.
// Tout est injecté (Telegram, base) : les tests utilisent des simulations, aucun achat réel.

export type StarOffer = {
  id: number; title: string; description: string; star_count: number;
  delivery: "paid_media" | "invoice_link"; active: boolean; adult_only: boolean;
  media: { id: number; ref: string; kind: "photo" | "video" }[];
  /** Nombre exact de photos annoncé (catalogue commercial). Absent : ancien format, toutes les photos liées comptent. */
  required_media?: number;
};
export type OrderStatus = "offered" | "paid" | "delivered" | "delivery_failed" | "refunded" | "cancelled";
export type StarOrder = {
  id: string; chat_id: number; offer_id: number | null; payload: string; delivery: StarOffer["delivery"];
  star_count: number; status: OrderStatus; telegram_payment_charge_id?: string | null; payer_tg_id?: number | null;
};

/** Une offre peut-elle être vendue en Stars ? (règles Telegram et limites de l'API) */
export function offerSellable(o: StarOffer): string | null {
  if (!o.active) return "Offre désactivée";
  // Prudence : on ne vend pas en Stars un contenu marqué réservé aux adultes (règles Telegram sur les biens numériques).
  if (o.adult_only) return "Contenu marqué réservé aux adultes : vente en Stars désactivée";
  if (!Number.isInteger(o.star_count) || o.star_count < 1 || o.star_count > (o.delivery === "paid_media" ? 10000 : 10000)) return "Prix en Stars invalide";
  if (!o.media.length) return "Aucun média associé à l'offre";
  // Jamais de paiement pour un contenu qui ne pourrait pas être livré en entier.
  if (o.required_media !== undefined && o.media.length !== o.required_media) return `Offre incomplète : ${o.media.length} photo(s) sur ${o.required_media}`;
  // Média payant Telegram : 10 éléments maximum. Lien de facture : photos livrées une à une après paiement (20 maximum).
  if (o.media.length > (o.delivery === "paid_media" ? 10 : 20)) return o.delivery === "paid_media" ? "10 médias maximum par offre" : "20 photos maximum par offre";
  if (o.title.length < 1 || o.title.length > 32 || o.description.length < 1 || o.description.length > 255) return "Titre (1-32) ou description (1-255) invalide";
  return null;
}

/**
 * Légende courte affichée dans la discussion (sous l'aperçu flouté) : ce que c'est et le prix, rien de plus.
 * Les conditions (produit, nature des contenus, livraison) sont affichées une seule fois, sur l'écran de paiement
 * officiel Telegram, juste avant de payer : voir invoiceDescription.
 */
export function offerCaption(o: Pick<StarOffer, "star_count" | "media" | "required_media">): string {
  const n = o.required_media ?? o.media.length;
  return n > 1
    ? `${n} photos exclusives rien que pour les curieux 🤍\nDébloque le pack pour ${o.star_count} ⭐`
    : `Une petite photo exclusive rien que pour les curieux 🤍\nDébloque-la pour ${o.star_count} ⭐`;
}

/** Bouton sous l'aperçu : ouvre l'écran de paiement Telegram Stars. */
export function unlockButton(starCount: number): string {
  return `🔓 Débloquer · ${starCount} ⭐`;
}

/**
 * Description de l'écran de paiement (255 caractères maximum, limite Telegram). Elle porte les conditions :
 * description du produit + conditions d'achat du compte. Si les deux ne tiennent pas, les conditions passent avant
 * (le titre de la facture nomme déjà le produit) : elles ne sont jamais tronquées.
 */
export function invoiceDescription(o: Pick<StarOffer, "description">, termsLine: string | null): string {
  const terms = (termsLine ?? "").trim().slice(0, 255);
  const desc = o.description.trim();
  if (!terms) return desc.slice(0, 255);
  const both = `${desc}\n${terms}`;
  return both.length <= 255 ? both : terms;
}

/** Texte de présentation complet (média payant natif, sans écran de facture séparé) : légende + conditions. */
export function offerText(o: StarOffer, termsLine: string | null): string {
  return [offerCaption(o), termsLine?.trim()].filter(Boolean).join("\n");
}

/** Aperçu flouté d'un ensemble de photos : chemin de stockage déterministe (photos triées), jamais l'original. */
export function previewKey(userId: string, mediaIds: number[]): string {
  return `stars-previews/${userId}/set-${[...new Set(mediaIds)].sort((a, b) => a - b).join("-")}.jpg`;
}

export function newPayload(): string {
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  return "o_" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

// ---------- Choix de l'offre adaptée à la demande (sans appel IA) ----------
const WORD_NUM: Record<string, number> = { une: 1, un: 1, deux: 2, trois: 3, quatre: 4, cinq: 5, six: 6, sept: 7, huit: 8, neuf: 9, dix: 10, douze: 12, quinze: 15, vingt: 20 };
const norm = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
/** Nombre de photos demandé (« 3 photos », « trois photos »), ou null. */
export function requestedPhotoCount(text: string): number | null {
  const t = norm(text);
  const m = t.match(/(?:^|[^a-z0-9])(\d{1,2}|une?|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|douze|quinze|vingt)\s+(?:photos?|images?|pics?|cliches?|nudes?)(?![a-z0-9])/);
  if (!m) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : WORD_NUM[m[1]];
  return n && n > 0 && n <= 50 ? n : null;
}
/**
 * Offre la plus adaptée parmi les offres vendables, triées par prix :
 * 1. une offre nommée (« VIP », « premium », « découverte ») ;
 * 2. un nombre de photos demandé → la plus petite offre qui le couvre ;
 * 3. « pack », « plusieurs », « des photos » → le pack le moins cher ;
 * 4. sinon (prix, une photo) → l'offre la moins chère (photo à l'unité).
 */
export function chooseStarOffer<T extends StarOffer>(offers: T[], text: string): T | null {
  const list = [...offers].sort((a, b) => a.star_count - b.star_count || a.id - b.id);
  if (!list.length) return null;
  const t = ` ${norm(text)} `;
  const has = (w: string) => new RegExp(`[^a-z0-9]${w}[^a-z0-9]`).test(t);
  const size = (o: StarOffer) => o.required_media ?? o.media.length;
  const named = list.find((o) => norm(o.title).split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !["pack", "photo", "photos", "exclusive", "star", "stars", "test"].includes(w)).some(has));
  if (named) return named;
  const n = requestedPhotoCount(text);
  if (n !== null) return list.find((o) => size(o) >= n) ?? list[list.length - 1];
  if (["packs?", "lot", "plusieurs", "des photos", "toutes? tes photos", "collection", "serie", "album"].some(has)) return list.find((o) => size(o) > 1) ?? list[0];
  return list[0];
}

// ---------- Présentation d'une offre (dans la discussion Business) ----------
export interface PresentDeps {
  openOrder(offer: StarOffer, payload: string): Promise<StarOrder | "already_open">;
  setOrderMessage(orderId: string, messageId: number | null, invoiceLink: string | null): Promise<void>;
  cancelOrder(orderId: string, error: string): Promise<void>;
  mediaUrl(ref: string): Promise<string>;
  /** Aperçu flouté déjà préparé pour ces photos (URL temporaire), ou null : le message part alors sans image. */
  previewUrl?(mediaIds: number[]): Promise<{ url: string } | null>;
  tg(method: string, body: Record<string, unknown>): Promise<any>;
  connectionId: string; tgChatId: number;
}
export type PresentResult = { ok: true; orderId: string; messageId: number; text: string; withPreview?: boolean } | { ok: false; reason: string; alreadyOpen?: boolean };

export async function presentStarsOffer(d: PresentDeps, offer: StarOffer, termsLine: string | null): Promise<PresentResult> {
  const bad = offerSellable(offer);
  if (bad) return { ok: false, reason: bad };
  const order = await d.openOrder(offer, newPayload());
  if (order === "already_open") return { ok: false, reason: "Offre déjà présentée et en attente de paiement", alreadyOpen: true };
  try {
    if (offer.delivery === "paid_media") {
      const text = offerText(offer, termsLine);
      const media = [];
      for (const m of offer.media) media.push({ type: m.kind, media: await d.mediaUrl(m.ref) });
      const res = await d.tg("sendPaidMedia", {
        business_connection_id: d.connectionId, chat_id: d.tgChatId, star_count: offer.star_count,
        media, payload: order.payload, caption: text.slice(0, 1024), protect_content: true,
      });
      await d.setOrderMessage(order.id, res.message_id, null);
      return { ok: true, orderId: order.id, messageId: res.message_id, text };
    }
    const caption = offerCaption(offer);
    // Aperçu flouté préparé à l'avance (jamais l'original). Une erreur de lecture de l'aperçu n'empêche pas la vente.
    const preview = d.previewUrl ? await d.previewUrl(offer.media.map((m) => m.id)).catch(() => null) : null;
    // Pas de business_connection_id ici : le lien est créé au nom du BOT, donc les Stars sont créditées au bot
    // et Telegram envoie au bot la pré-validation puis successful_payment (preuve vérifiable côté serveur).
    // Créé au nom du compte Business, le paiement échapperait au bot (aucune mise à jour, rien dans getStarTransactions).
    const link: string = await d.tg("createInvoiceLink", {
      title: offer.title, description: invoiceDescription(offer, termsLine),
      payload: order.payload, currency: "XTR", prices: [{ label: offer.title, amount: offer.star_count }],
      ...(preview ? { photo_url: preview.url } : {}),
    });
    const reply_markup = { inline_keyboard: [[{ text: unlockButton(offer.star_count), url: link }]] };
    let res: any = null;
    if (preview) {
      try {
        res = await d.tg("sendPhoto", { business_connection_id: d.connectionId, chat_id: d.tgChatId, photo: preview.url, caption, reply_markup, protect_content: true });
      } catch (e) {
        // Seul un refus explicite de Telegram (rien n'a été envoyé) autorise l'envoi du texte seul : jamais de double message.
        if (!/Bad Request/i.test(String((e as Error).message ?? e))) throw e;
      }
    }
    if (!res) res = await d.tg("sendMessage", { business_connection_id: d.connectionId, chat_id: d.tgChatId, text: caption, reply_markup });
    await d.setOrderMessage(order.id, res.message_id, link);
    return { ok: true, orderId: order.id, messageId: res.message_id, text: caption, withPreview: !!res.photo };
  } catch (e) {
    // Rien n'a été présenté : l'offre ouverte est annulée pour ne pas bloquer une prochaine demande.
    await d.cancelOrder(order.id, String((e as Error).message ?? e).slice(0, 300));
    return { ok: false, reason: String((e as Error).message ?? e) };
  }
}

// ---------- Événements de paiement officiels Telegram ----------
export interface PaymentDeps {
  findOrder(payload: string): Promise<(StarOrder & { user_id: string; offer_active: boolean; media: StarOffer["media"]; tg_chat_id: number; connection_id: string | null }) | null>;
  /** Enregistre un événement ; retourne false si ce paiement a déjà été enregistré (doublon). */
  recordEvent(e: { kind: string; order_id: string | null; charge_id: string | null; star_count: number | null; update_id: number | null; detail?: Record<string, unknown>; user_id: string | null }): Promise<boolean>;
  /** Passage atomique offered → paid ; false si la commande n'était plus « offered » (doublon / déjà payée). */
  markPaid(orderId: string, chargeId: string | null, payerId: number | null): Promise<boolean>;
  markDelivered(orderId: string): Promise<void>;
  markDeliveryFailed(orderId: string, error: string): Promise<void>;
  markRefunded(orderId: string): Promise<void>;
  /** Livraison après paiement (pack via lien de facture) : chaque média est envoyé une seule fois. */
  deliver(order: StarOrder & { media: StarOffer["media"]; tg_chat_id: number; connection_id: string | null }): Promise<void>;
  answerPreCheckout(id: string, ok: boolean, error?: string): Promise<void>;
  onPaid(order: StarOrder & { user_id: string }): Promise<void>;
  /** Paiement confirmé mais livraison en échec : le propriétaire est prévenu une fois (les reprises automatiques restent silencieuses). */
  onDeliveryFailed?(order: StarOrder & { user_id: string }, error: string): Promise<void>;
}

export type PaymentOutcome = "pre_checkout_ok" | "pre_checkout_rejected" | "paid_delivered" | "paid_delivery_failed" | "paid_by_telegram" | "duplicate" | "unknown" | "refunded" | "ignored";

export async function handlePaymentUpdate(u: any, d: PaymentDeps): Promise<PaymentOutcome> {
  const updateId = typeof u.update_id === "number" ? u.update_id : null;

  // 1. Pré-validation : Telegram attend une réponse en moins de 10 s. On ne valide que ce qui correspond exactement à une offre ouverte.
  if (u.pre_checkout_query) {
    const q = u.pre_checkout_query;
    const o = await d.findOrder(String(q.invoice_payload ?? ""));
    const reason = !o ? "Commande introuvable"
      : o.status !== "offered" ? "Cette commande a déjà été réglée ou annulée"
      : q.currency !== "XTR" ? "Devise non acceptée"
      : Number(q.total_amount) !== o.star_count ? "Montant différent de l'offre"
      : !o.offer_active ? "Cette offre n'est plus disponible" : null;
    await d.answerPreCheckout(q.id, !reason, reason ?? undefined);
    await d.recordEvent({ kind: reason ? "pre_checkout_rejected" : "pre_checkout_ok", order_id: o?.id ?? null, charge_id: null, star_count: Number(q.total_amount) || null, update_id: updateId, detail: reason ? { reason } : {}, user_id: o?.user_id ?? null });
    return reason ? "pre_checkout_rejected" : "pre_checkout_ok";
  }

  const msg = u.message ?? u.business_message;
  // 2. Paiement confirmé par Telegram (facture) : seule preuve acceptée pour livrer un pack.
  if (msg?.successful_payment) {
    const p = msg.successful_payment;
    if (p.currency !== "XTR") return "ignored";
    const o = await d.findOrder(String(p.invoice_payload ?? ""));
    const charge = String(p.telegram_payment_charge_id ?? "");
    if (!o) {
      await d.recordEvent({ kind: "unknown_payload", order_id: null, charge_id: charge || null, star_count: p.total_amount ?? null, update_id: updateId, user_id: null });
      return "unknown";
    }
    const fresh = await d.recordEvent({ kind: "successful_payment", order_id: o.id, charge_id: charge, star_count: p.total_amount, update_id: updateId, user_id: o.user_id });
    if (!fresh) return "duplicate";
    if (!(await d.markPaid(o.id, charge, msg.from?.id ?? null))) return "duplicate";
    await d.onPaid(o);
    try {
      await d.deliver(o);
      await d.markDelivered(o.id);
      return "paid_delivered";
    } catch (e) {
      const err = String((e as Error).message ?? e);
      await d.markDeliveryFailed(o.id, err);
      // L'alerte ne doit jamais empêcher l'enregistrement de l'échec ni faire rejouer le paiement.
      await d.onDeliveryFailed?.(o, err).catch(() => {});
      return "paid_delivery_failed";
    }
  }

  // 3. Média payant acheté : Telegram a déjà débloqué le contenu pour l'acheteur. On enregistre la vente.
  if (u.purchased_paid_media) {
    const pm = u.purchased_paid_media;
    const o = await d.findOrder(String(pm.paid_media_payload ?? ""));
    if (!o) {
      await d.recordEvent({ kind: "unknown_payload", order_id: null, charge_id: null, star_count: null, update_id: updateId, user_id: null });
      return "unknown";
    }
    // Pas d'identifiant de paiement dans cette mise à jour : la commande elle-même sert de verrou (offered → paid une seule fois).
    if (!(await d.markPaid(o.id, `paid_media:${o.id}`, pm.from?.id ?? null))) {
      await d.recordEvent({ kind: "duplicate_ignored", order_id: o.id, charge_id: null, star_count: null, update_id: updateId, user_id: o.user_id });
      return "duplicate";
    }
    await d.recordEvent({ kind: "purchased_paid_media", order_id: o.id, charge_id: `paid_media:${o.id}`, star_count: o.star_count, update_id: updateId, user_id: o.user_id });
    await d.markDelivered(o.id);
    await d.onPaid(o);
    return "paid_by_telegram";
  }

  // 4. Remboursement signalé par Telegram.
  if (msg?.refunded_payment) {
    const r = msg.refunded_payment;
    const o = await d.findOrder(String(r.invoice_payload ?? ""));
    const fresh = await d.recordEvent({ kind: "refunded_payment", order_id: o?.id ?? null, charge_id: String(r.telegram_payment_charge_id ?? "") || null, star_count: r.total_amount ?? null, update_id: updateId, user_id: o?.user_id ?? null });
    if (o && fresh) await d.markRefunded(o.id);
    return fresh ? "refunded" : "duplicate";
  }
  return "ignored";
}

// ---------- Commandes /terms et /paysupport ----------
export type StarsTextRow = { stars_enabled: boolean | null; stars_test_tg_user_id: number | string | null; stars_terms_text: string | null; stars_support_text: string | null };
/**
 * Textes de conditions et d'assistance à afficher : ceux du compte dont la vente Stars est ouverte, sinon, en mode test,
 * ceux du compte dont la personne qui écrit au bot est le compte de test autorisé (elle reçoit des offres Stars : elle doit
 * voir les vraies conditions). Personne d'autre ne voit les textes d'un compte fermé à la vente (repli générique).
 */
export function starsTextsFor(rows: StarsTextRow[], tgUserId: number): StarsTextRow | null {
  return rows.find((r) => r.stars_enabled === true)
    ?? rows.find((r) => r.stars_test_tg_user_id !== null && Number(r.stars_test_tg_user_id) === Number(tgUserId))
    ?? null;
}

// ---------- Mode test : un seul contact choisi par l'administrateur ----------
/** Les offres Stars sont actives pour ce contact : vente ouverte à tous, ou contact marqué « test Stars ». */
export function starsActiveFor(salesEnabled: boolean, chatIsTest: boolean): boolean {
  return salesEnabled || chatIsTest;
}

// ---------- Diagnostic : structure des mises à jour liées aux paiements (jamais leur contenu) ----------
const PAYMENT_FIELDS = ["paid_media", "paid_star_count", "successful_payment", "refunded_payment", "invoice", "paid_message_price_changed", "gift", "unique_gift"];
const KNOWN_UPDATES = ["update_id", "message", "callback_query", "business_connection", "business_message", "edited_business_message", "deleted_business_messages", "pre_checkout_query", "purchased_paid_media"];
export type PaymentDiagnostic = { update_keys: string[]; payment_fields: string[]; business: boolean; from_bot: boolean };
/** null si la mise à jour n'a rien à voir avec un paiement. */
export function paymentDiagnostic(u: any): PaymentDiagnostic | null {
  const m = u?.business_message ?? u?.message;
  const fields = m ? PAYMENT_FIELDS.filter((k) => k in m) : [];
  const unknown = Object.keys(u ?? {}).filter((k) => !KNOWN_UPDATES.includes(k));
  if (!fields.length && !unknown.length) return null;
  return { update_keys: Object.keys(u), payment_fields: fields, business: !!u.business_message, from_bot: !!m?.sender_business_bot };
}

// ---------- Réconciliation avec getStarTransactions (historique officiel des Stars du bot) ----------
export type StarTx = { id: string; amount: number; date: number; source?: { type?: string; transaction_type?: string; invoice_payload?: string; paid_media_payload?: string; user?: { id: number } } };
export type ReconOrder = { id: string; payload: string; status: string; delivery: "paid_media" | "invoice_link"; star_count: number };
export type ReconMatch = { order: ReconOrder; tx: StarTx; charge: string; payer: number | null; confirm: boolean; problem: string | null };
/** Associe les paiements officiels du bot à nos commandes par payload. confirm = commande encore ouverte à confirmer. */
export function matchStarTransactions(txs: StarTx[], orders: ReconOrder[]): ReconMatch[] {
  const byPayload = new Map(orders.map((o) => [o.payload, o]));
  const out: ReconMatch[] = [];
  for (const t of txs) {
    const s = t.source;
    if (s?.type !== "user") continue; // remboursements, retraits, etc. : pas des achats
    const payload = s.paid_media_payload ?? s.invoice_payload;
    const o = payload ? byPayload.get(payload) : undefined;
    if (!o) continue;
    const problem = t.amount !== o.star_count ? `montant ${t.amount} ≠ prix ${o.star_count}` : null;
    out.push({
      order: o, tx: t, payer: s.user?.id ?? null, problem,
      charge: s.transaction_type === "invoice_payment" ? String(t.id) : `paid_media:${o.id}`,
      confirm: !problem && ["offered", "cancelled"].includes(o.status),
    });
  }
  return out;
}

// ---------- Envoi manuel d'une offre au compte de test (bouton du tableau de bord) ----------
export type ManualTestInput = {
  isAdmin: boolean;
  allowedTgId: number | null;          // bot_settings.stars_test_tg_user_id : saisi explicitement par l'administrateur
  chat: { tg_chat_id: number; do_not_contact: boolean } | null;
  offer: StarOffer | null;
  hasConnection: boolean;
};
/** null = envoi autorisé ; sinon la raison du refus. Aucune exception : ce n'est jamais envoyé à un autre contact. */
export function manualTestSendRefusal(p: ManualTestInput): string | null {
  if (!p.isAdmin) return "Accès refusé : réservé aux administrateurs";
  if (!p.allowedTgId) return "Aucun identifiant Telegram de test autorisé : renseigne-le dans Aperçus & ventes";
  if (!p.chat) return "Contact introuvable";
  if (Number(p.chat.tg_chat_id) !== Number(p.allowedTgId)) return "Ce contact n'est pas le compte de test autorisé : aucun envoi";
  if (p.chat.do_not_contact) return "Ce contact a demandé à ne plus être contacté";
  if (!p.offer) return "Offre introuvable";
  if (!p.hasConnection) return "Connexion Telegram Business indisponible";
  return offerSellable(p.offer);
}
/** Le mode test automatique ne s'applique qu'au compte explicitement autorisé. */
export function isAuthorizedTestChat(chatIsTest: boolean, chatTgId: number, allowedTgId: number | null): boolean {
  return chatIsTest && !!allowedTgId && Number(chatTgId) === Number(allowedTgId);
}
