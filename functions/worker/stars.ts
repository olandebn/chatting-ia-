// Relais IA V4 — paiements Telegram Stars (XTR).
// Architecture (Bot API 10.5, vérifiée le 4 déc. 2026) :
// - Les discussions passent par Telegram Business (business_connection_id).
// - sendPaidMedia accepte business_connection_id : le média reste flouté par Telegram jusqu'au paiement.
//   C'est Telegram qui débloque : aucun contenu n'est livré avant paiement, par construction.
//   L'achat est signalé par la mise à jour purchased_paid_media (avec notre payload).
// - sendInvoice n'accepte PAS business_connection_id : pour un pack livré après paiement, on crée un lien
//   createInvoiceLink (XTR) envoyé dans la discussion ; la livraison n'a lieu qu'après successful_payment.
// - Aucune logique ici ne crédite, ne débloque ni ne livre sur une simple déclaration du contact.
// Tout est injecté (Telegram, base) : les tests utilisent des simulations, aucun achat réel.

export type StarOffer = {
  id: number; title: string; description: string; star_count: number;
  delivery: "paid_media" | "invoice_link"; active: boolean; adult_only: boolean;
  media: { id: number; ref: string; kind: "photo" | "video" }[];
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
  if (o.media.length > 10) return "10 médias maximum par offre";
  if (o.title.length < 1 || o.title.length > 32 || o.description.length < 1 || o.description.length > 255) return "Titre (1-32) ou description (1-255) invalide";
  return null;
}

/** Texte de présentation : prix et description affichés AVANT l'achat. */
export function offerText(o: StarOffer, termsLine: string | null): string {
  const lines = [`${o.title} — ${o.star_count} ⭐`, o.description];
  lines.push(o.delivery === "paid_media"
    ? `Le contenu se débloque directement ici après paiement en Telegram Stars.`
    : `Paiement en Telegram Stars via le bouton ci-dessous ; le contenu arrive ici dès que Telegram confirme le paiement.`);
  if (termsLine) lines.push(termsLine);
  return lines.join("\n");
}

export function newPayload(): string {
  const b = new Uint8Array(16); crypto.getRandomValues(b);
  return "o_" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

// ---------- Présentation d'une offre (dans la discussion Business) ----------
export interface PresentDeps {
  openOrder(offer: StarOffer, payload: string): Promise<StarOrder | "already_open">;
  setOrderMessage(orderId: string, messageId: number | null, invoiceLink: string | null): Promise<void>;
  cancelOrder(orderId: string, error: string): Promise<void>;
  mediaUrl(ref: string): Promise<string>;
  tg(method: string, body: Record<string, unknown>): Promise<any>;
  connectionId: string; tgChatId: number;
}
export type PresentResult = { ok: true; orderId: string; messageId: number; text: string } | { ok: false; reason: string; alreadyOpen?: boolean };

export async function presentStarsOffer(d: PresentDeps, offer: StarOffer, termsLine: string | null): Promise<PresentResult> {
  const bad = offerSellable(offer);
  if (bad) return { ok: false, reason: bad };
  const order = await d.openOrder(offer, newPayload());
  if (order === "already_open") return { ok: false, reason: "Offre déjà présentée et en attente de paiement", alreadyOpen: true };
  const text = offerText(offer, termsLine);
  try {
    if (offer.delivery === "paid_media") {
      const media = [];
      for (const m of offer.media) media.push({ type: m.kind, media: await d.mediaUrl(m.ref) });
      const res = await d.tg("sendPaidMedia", {
        business_connection_id: d.connectionId, chat_id: d.tgChatId, star_count: offer.star_count,
        media, payload: order.payload, caption: text.slice(0, 1024), protect_content: true,
      });
      await d.setOrderMessage(order.id, res.message_id, null);
      return { ok: true, orderId: order.id, messageId: res.message_id, text };
    }
    const link: string = await d.tg("createInvoiceLink", {
      business_connection_id: d.connectionId, title: offer.title, description: offer.description,
      payload: order.payload, currency: "XTR", prices: [{ label: offer.title, amount: offer.star_count }],
    });
    const res = await d.tg("sendMessage", {
      business_connection_id: d.connectionId, chat_id: d.tgChatId, text,
      reply_markup: { inline_keyboard: [[{ text: `Payer ${offer.star_count} ⭐`, url: link }]] },
    });
    await d.setOrderMessage(order.id, res.message_id, link);
    return { ok: true, orderId: order.id, messageId: res.message_id, text };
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
      await d.markDeliveryFailed(o.id, String((e as Error).message ?? e));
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
