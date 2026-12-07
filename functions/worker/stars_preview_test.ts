// Offre Stars avec aperçu flouté : affichage court, aperçu contrôlé, paiement / remboursement / livraison inchangés.
// Données fictives uniquement : aucun appel Telegram réel, aucune photo réelle.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { handlePaymentUpdate, invoiceDescription, offerCaption, presentStarsOffer, previewKey, type PaymentDeps, type StarOffer, type StarOrder, unlockButton } from "./stars.ts";
import { jpegSize, PREVIEW_MAX_BYTES, previewIdsError, previewRejection } from "./stars_preview.ts";

const TERMS = "Contenus proposés par Lina, créatrice virtuelle. Paiement en Telegram Stars, livraison dans cette conversation dès que le paiement est confirmé.";
const ONE: StarOffer = { id: 5, title: "Photo exclusive", description: "1 photo exclusive, envoyée dans cette conversation après paiement.", star_count: 35, delivery: "invoice_link", active: true, adult_only: false, required_media: 1, media: [{ id: 7, ref: "u/orig-7.jpg", kind: "photo" }] };
const PACK: StarOffer = { ...ONE, id: 6, title: "Pack Découverte", description: "3 photos exclusives, envoyées dans cette conversation après paiement.", star_count: 90, required_media: 3,
  media: [{ id: 9, ref: "u/orig-9.jpg", kind: "photo" }, { id: 8, ref: "u/orig-8.jpg", kind: "photo" }, { id: 10, ref: "u/orig-10.jpg", kind: "photo" }] };
const PREVIEW = "https://storage.test/signed/stars-previews/u/set-7.jpg";

type Call = { method: string; body: Record<string, unknown> };
function sim(opts: { preview?: boolean | "throws"; sendPhotoError?: string } = {}) {
  const calls: Call[] = [];
  const orders: StarOrder[] = [];
  const state = { cancelled: [] as string[], messages: [] as { id: string; mid: number | null; link: string | null }[] };
  const deps = {
    connectionId: "bc1", tgChatId: 4242,
    // L'original n'est jamais lu pour une offre avec facture : toute tentative fait échouer le test.
    mediaUrl: async (_ref: string): Promise<string> => { throw new Error("original lu avant paiement"); },
    previewUrl: opts.preview === undefined || opts.preview === false ? undefined
      : async (_ids: number[]) => { if (opts.preview === "throws") throw new Error("stockage indisponible"); return { url: PREVIEW }; },
    tg: async (method: string, body: Record<string, unknown>) => {
      calls.push({ method, body });
      if (method === "createInvoiceLink") return "https://t.me/$fake-invoice";
      if (method === "sendPhoto") {
        if (opts.sendPhotoError) throw new Error(opts.sendPhotoError);
        return { message_id: 501, photo: [{ file_id: "p" }] };
      }
      return { message_id: 502 };
    },
    openOrder: async (o: StarOffer, payload: string) => {
      if (orders.some((x) => x.offer_id === o.id && x.status === "offered")) return "already_open" as const;
      const ord: StarOrder = { id: `ord${orders.length + 1}`, chat_id: 1, offer_id: o.id, payload, delivery: o.delivery, star_count: o.star_count, status: "offered" };
      orders.push(ord); return ord;
    },
    setOrderMessage: async (id: string, mid: number | null, link: string | null) => { state.messages.push({ id, mid, link }); },
    cancelOrder: async (id: string) => { state.cancelled.push(id); const o = orders.find((x) => x.id === id); if (o) o.status = "cancelled"; },
  };
  return { deps, calls, orders, state };
}

// ---------- Affichage ----------
Deno.test("légende courte : deux lignes, le prix, rien d'autre (photo seule et pack)", () => {
  const one = offerCaption(ONE), pack = offerCaption(PACK);
  assertEquals(one, "Une petite photo exclusive rien que pour les curieux 🤍\nDébloque-la pour 35 ⭐");
  assertEquals(pack, "3 photos exclusives rien que pour les curieux 🤍\nDébloque le pack pour 90 ⭐");
  for (const t of [one, pack]) {
    assertEquals(t.split("\n").length, 2);
    assert(t.length <= 90, "lisible sur téléphone");
    assert(!/paiement|livraison|conversation/i.test(t), "aucune répétition des conditions dans la discussion");
  }
  assertEquals(unlockButton(35), "🔓 Débloquer · 35 ⭐");
});

Deno.test("écran de paiement : produit + conditions une seule fois ; conditions jamais tronquées", () => {
  assertEquals(invoiceDescription(ONE, TERMS), `${ONE.description}\n${TERMS}`);
  const longTerms = "Conditions : " + "x".repeat(200);
  assertEquals(invoiceDescription(ONE, longTerms), longTerms); // trop long ensemble → les conditions entières, le titre nomme le produit
  assertEquals(invoiceDescription(ONE, null), ONE.description);
  assert(invoiceDescription(PACK, TERMS).length <= 255);
});

Deno.test("avec aperçu : photo floutée + bouton Débloquer ; facture du bot avec la même image ; jamais l'original", async () => {
  const s = sim({ preview: true });
  const r = await presentStarsOffer(s.deps, ONE, TERMS);
  assert(r.ok && r.withPreview);
  assertEquals(s.calls.map((c) => c.method), ["createInvoiceLink", "sendPhoto"]);
  const [inv, photo] = s.calls;
  assert(!("business_connection_id" in inv.body), "facture au nom du bot : paiement confirmé au serveur");
  assertEquals(inv.body.currency, "XTR");
  assertEquals(inv.body.prices, [{ label: "Photo exclusive", amount: 35 }]);
  assertEquals(inv.body.photo_url, PREVIEW);
  assert(String(inv.body.description).includes("créatrice virtuelle"), "nature des contenus affichée avant de payer");
  assertEquals(photo.body.business_connection_id, "bc1");
  assertEquals(photo.body.photo, PREVIEW);
  assertEquals(photo.body.caption, offerCaption(ONE));
  assertEquals(photo.body.protect_content, true);
  assertEquals(photo.body.reply_markup, { inline_keyboard: [[{ text: "🔓 Débloquer · 35 ⭐", url: "https://t.me/$fake-invoice" }]] });
  assert(!("has_spoiler" in photo.body));
  assert(!JSON.stringify(s.calls).includes("orig-"), "aucune référence à une photo originale avant paiement");
  assertEquals(s.state.messages, [{ id: "ord1", mid: 501, link: "https://t.me/$fake-invoice" }]);
});

Deno.test("sans aperçu préparé (ou stockage en panne) : le même texte court et le bouton, sans image", async () => {
  for (const preview of [false, "throws"] as const) {
    const s = sim({ preview });
    const r = await presentStarsOffer(s.deps, PACK, TERMS);
    assert(r.ok && !r.withPreview);
    assertEquals(s.calls.map((c) => c.method), ["createInvoiceLink", "sendMessage"]);
    assert(!("photo_url" in s.calls[0].body));
    assertEquals(s.calls[1].body.text, offerCaption(PACK));
  }
});

Deno.test("aperçu refusé par Telegram (Bad Request) : un seul message texte, jamais deux offres", async () => {
  const s = sim({ preview: true, sendPhotoError: "Telegram sendPhoto: Bad Request: wrong file identifier/HTTP URL specified" });
  const r = await presentStarsOffer(s.deps, ONE, TERMS);
  assert(r.ok && !r.withPreview);
  assertEquals(s.calls.map((c) => c.method), ["createInvoiceLink", "sendPhoto", "sendMessage"]);
  assertEquals(s.state.messages.length, 1);
});

Deno.test("aperçu sans réponse claire (délai dépassé) : aucun second envoi, la commande est annulée", async () => {
  const s = sim({ preview: true, sendPhotoError: "Telegram sendPhoto : pas de réponse (Signal timed out.)" });
  const r = await presentStarsOffer(s.deps, ONE, TERMS);
  assert(!r.ok);
  assertEquals(s.calls.filter((c) => c.method === "sendMessage").length, 0);
  assertEquals(s.state.cancelled, ["ord1"]);
});

Deno.test("doublon : une seconde présentation de la même offre au même contact n'envoie rien", async () => {
  const s = sim({ preview: true });
  assert((await presentStarsOffer(s.deps, ONE, TERMS)).ok);
  const again = await presentStarsOffer(s.deps, ONE, TERMS);
  assert(!again.ok && again.alreadyOpen);
  assertEquals(s.calls.filter((c) => c.method === "sendPhoto").length, 1);
});

// ---------- Paiement, livraison, remboursement (inchangés : preuve officielle Telegram uniquement) ----------
function payment(order: StarOrder, media: StarOffer["media"]) {
  const ev = new Set<string>(); const delivered: number[] = []; const log: string[] = [];
  const full = () => ({ ...order, user_id: "u1", offer_active: true, media, tg_chat_id: 4242, connection_id: "bc1" });
  const d: PaymentDeps = {
    findOrder: async (p) => p === order.payload ? full() : null,
    recordEvent: async (e) => { const k = `${e.kind}:${e.charge_id ?? e.update_id}`; if (ev.has(k)) return false; ev.add(k); return true; },
    markPaid: async () => { if (order.status !== "offered") return false; order.status = "paid"; return true; },
    markDelivered: async () => { order.status = "delivered"; },
    markDeliveryFailed: async () => { order.status = "delivery_failed"; },
    markRefunded: async () => { order.status = "refunded"; },
    deliver: async (o) => { for (const m of o.media) delivered.push(m.id); },
    answerPreCheckout: async (_id, ok) => { log.push(ok ? "pre_ok" : "pre_ko"); },
    onPaid: async () => { log.push("paid"); },
  };
  return { d, delivered, log };
}

Deno.test("après un envoi avec aperçu : paiement confirmé par Telegram → livraison des vraies photos une seule fois ; remboursement suivi", async () => {
  const s = sim({ preview: true });
  const r = await presentStarsOffer(s.deps, PACK, TERMS);
  assert(r.ok);
  const order = s.orders[0];
  const p = payment(order, PACK.media);
  // Une simple déclaration du contact n'est pas une preuve : rien n'est livré.
  assertEquals(await handlePaymentUpdate({ update_id: 1, business_message: { text: "j'ai payé" } }, p.d), "ignored");
  assertEquals(p.delivered, []);
  assertEquals(await handlePaymentUpdate({ update_id: 2, pre_checkout_query: { id: "q", currency: "XTR", total_amount: 89, invoice_payload: order.payload } }, p.d), "pre_checkout_rejected");
  assertEquals(await handlePaymentUpdate({ update_id: 3, pre_checkout_query: { id: "q2", currency: "XTR", total_amount: 90, invoice_payload: order.payload } }, p.d), "pre_checkout_ok");
  const paid = { update_id: 4, message: { from: { id: 4242 }, successful_payment: { currency: "XTR", total_amount: 90, invoice_payload: order.payload, telegram_payment_charge_id: "ch_1" } } };
  assertEquals(await handlePaymentUpdate(paid, p.d), "paid_delivered");
  assertEquals(p.delivered, [9, 8, 10]);
  assertEquals(await handlePaymentUpdate({ ...paid, update_id: 5 }, p.d), "duplicate");
  assertEquals(p.delivered.length, 3, "aucune seconde livraison");
  assertEquals(await handlePaymentUpdate({ update_id: 6, message: { refunded_payment: { currency: "XTR", total_amount: 90, invoice_payload: order.payload, telegram_payment_charge_id: "ch_1" } } }, p.d), "refunded");
  assertEquals(order.status, "refunded");
});

// ---------- Contrôle de l'aperçu reçu du navigateur ----------
function fakeJpeg(width: number, height: number, padTo = 0): Uint8Array {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
  const b = new Uint8Array(Math.max(head.length + 2, padTo));
  b.set(head); b[b.length - 2] = 0xff; b[b.length - 1] = 0xd9;
  return b;
}

Deno.test("aperçu accepté : petit JPEG flouté ; refusé : trop lourd (détail), trop grand, pas un JPEG", () => {
  assertEquals(jpegSize(fakeJpeg(512, 384)), { width: 512, height: 384 });
  assertEquals(previewRejection(fakeJpeg(512, 384, 8000)), null);
  assert(previewRejection(fakeJpeg(512, 384, PREVIEW_MAX_BYTES + 1))!.includes("floutée"));
  assert(previewRejection(fakeJpeg(1280, 960))!.includes("Dimensions"));
  assert(previewRejection(fakeJpeg(40, 30))!.includes("Dimensions"));
  assert(previewRejection(new TextEncoder().encode("\x89PNG...."))!.includes("JPEG"));
  assert(previewRejection(new Uint8Array())!.includes("vide"));
});

Deno.test("aperçu : 1 à 10 photos distinctes, chemin déterministe et séparé des originaux", () => {
  assertEquals(previewIdsError([7]), null);
  assert(previewIdsError([]) !== null && previewIdsError([1, 1]) !== null && previewIdsError(Array.from({ length: 11 }, (_, i) => i + 1)) !== null);
  assert(previewIdsError([0]) !== null && previewIdsError(["7"]) !== null);
  assertEquals(previewKey("u1", [10, 8, 9]), "stars-previews/u1/set-8-9-10.jpg");
  assertEquals(previewKey("u1", [9, 8, 10]), previewKey("u1", [8, 9, 10]));
});
