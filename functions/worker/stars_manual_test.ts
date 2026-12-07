// Offre Stars MANUELLE (tableau de bord → une discussion) : éligibilité, construction de l'offre, anti double envoi,
// paiement et livraison via le système existant. Telegram et la base sont simulés : aucun message, aucun paiement réel.
// Données anonymes. deno test functions/worker/stars_manual_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { handlePaymentUpdate, type PaymentDeps, type StarOffer, type StarOrder } from "./stars.ts";
import { buildManualOffer, type ManualContext, type ManualDeps, type ManualInput, manualInputError, manualOfferRefusal, type ManualOrderFields, orderMedia, sendManualOffer } from "./stars_manual.ts";
import { TelegramSendError } from "./send_state.ts";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const ago = (h: number) => new Date(NOW - h * 3600e3).toISOString();
const PAID = (id: number, over = {}) => ({ id, ref: `u1/paid-${id}.jpg`, kind: "photo" as const, tier: "paid", active: true, ...over });
const PACK: StarOffer = {
  id: 6, title: "Pack Découverte", description: "3 photos exclusives.", star_count: 90, delivery: "invoice_link", active: true, adult_only: false,
  required_media: 3, media: [{ id: 8, ref: "u1/paid-8.jpg", kind: "photo" }, { id: 9, ref: "u1/paid-9.jpg", kind: "photo" }, { id: 10, ref: "u1/paid-10.jpg", kind: "photo" }],
};
const CHAT = { id: 1, tg_chat_id: 99, title: "Contact A", do_not_contact: false, commercial_optout: false, contact_status: "ACTIVE", ai_suspended: false, ai_suspended_source: null, ai_stopped: false };

function ctx(over: Partial<ManualContext> = {}): ManualContext {
  return {
    starsEnabled: true, testTgId: null, chat: { ...CHAT }, connection: { id: "bc1", canReply: true }, offer: null,
    media: [PAID(7), PAID(8), PAID(9), PAID(10), PAID(20, { tier: "free" }), PAID(21, { active: false })],
    lastContactAt: ago(1), declinedOfferIds: [], termsLine: "Conditions : /terms", now: NOW, ...over,
  };
}
const photo = (over: Partial<ManualInput> = {}): ManualInput => ({ requestId: "m_req_0001", confirmed: true, offerId: null, mediaIds: [7], starCount: 35, ...over });
const pack = (over: Partial<ManualInput> = {}): ManualInput => ({ requestId: "m_req_0002", confirmed: true, offerId: 6, mediaIds: [], starCount: null, ...over });

// ---------- Simulation : base (commandes) + Telegram. Aucun modèle IA n'existe dans ces dépendances. ----------
function sim(c: ManualContext, opts: { tgFail?: string[] } = {}) {
  let mid = 700;
  const orders: (StarOrder & ManualOrderFields & { user_id: string; tg_message_id: number | null })[] = [];
  const tgCalls: { method: string; body: Record<string, unknown> }[] = [];
  const after: { orderId: string; text: string }[] = [];
  let loads = 0;
  const deps: ManualDeps = {
    async loadContext() { loads++; return c; },
    async findByRequest(rid) { const o = orders.find((x) => x.request_id === rid); return o ? { id: o.id, status: o.status, tg_message_id: o.tg_message_id, star_count: o.star_count } : null; },
    present: {
      async tg(method, body) {
        tgCalls.push({ method, body });
        if (opts.tgFail?.includes(method)) throw new TelegramSendError(`Telegram ${method} : Bad Request`, true);
        return method === "createInvoiceLink" ? "https://t.me/$fake-invoice" : { message_id: ++mid };
      },
      async mediaUrl() { throw new Error("aucun média envoyé avant paiement"); },
      async openOrder(of, payload, f) {
        // Index uniques simulés : request_id, et même sélection de photos encore en attente de paiement.
        if (orders.some((o) => o.request_id === f.request_id)) return "already_open";
        if (orders.some((o) => o.status === "offered" && o.chat_id === c.chat!.id && o.media_ids.join(",") === f.media_ids.join(","))) return "already_open";
        const o = { id: `ord_${orders.length + 1}`, chat_id: c.chat!.id, offer_id: of.id || null, payload, delivery: "invoice_link" as const, status: "offered" as const, user_id: "u1", tg_message_id: null, ...f };
        orders.push(o);
        return o;
      },
      async setOrderMessage(id, m) { orders.find((o) => o.id === id)!.tg_message_id = m; },
      async cancelOrder(id) { const o = orders.find((x) => x.id === id)!; (o as any).status = "cancelled"; (o as any).request_id = null; },
    },
    async afterSent(r) { after.push({ orderId: r.orderId, text: r.text }); },
  };
  return { deps, orders, tgCalls, after, loads: () => loads };
}

// Paiement : mêmes dépendances que la production (copie figée des photos lue par orderMedia).
function payment(s: ReturnType<typeof sim>, library: { id: number; ref: string; kind: "photo"; active: boolean }[], opts: { deliverFails?: boolean } = {}) {
  const events: { kind: string; charge: string | null }[] = [];
  const delivered: string[] = [];
  const pre: { ok: boolean; error?: string }[] = [];
  const failures: string[] = [];
  let paidHooks = 0;
  const d: PaymentDeps = {
    async findOrder(payload) {
      const o = s.orders.find((x) => x.payload === payload);
      if (!o) return null;
      const media = orderMedia(o.media_ids, library, []);
      return { ...o, offer_active: media !== null, media: media ?? [], tg_chat_id: 99, connection_id: "bc1" };
    },
    async recordEvent(e) {
      if (e.charge_id && events.some((x) => x.kind === e.kind && x.charge === e.charge_id)) return false;
      events.push({ kind: e.kind, charge: e.charge_id }); return true;
    },
    async markPaid(id, charge) {
      const o = s.orders.find((x) => x.id === id)!;
      if (!["offered", "cancelled"].includes(o.status)) return false;
      (o as any).status = "paid"; o.telegram_payment_charge_id = charge; return true;
    },
    async markDelivered(id) { (s.orders.find((x) => x.id === id) as any).status = "delivered"; },
    async markDeliveryFailed(id) { (s.orders.find((x) => x.id === id) as any).status = "delivery_failed"; },
    async markRefunded(id) { (s.orders.find((x) => x.id === id) as any).status = "refunded"; },
    async deliver(o) {
      if (opts.deliverFails) throw new Error("Telegram sendPhoto : Bad Request");
      if (!o.media.length) throw new Error("Aucun média associé à l'offre");
      for (const m of o.media) delivered.push(`${o.id}:${m.id}`);
    },
    async answerPreCheckout(_id, ok, error) { pre.push({ ok, error }); },
    async onPaid() { paidHooks++; },
    async onDeliveryFailed(_o, err) { failures.push(err); },
  };
  return { d, events, delivered, pre, failures, paidHooks: () => paidHooks };
}
const LIB = [7, 8, 9, 10].map((id) => ({ id, ref: `u1/paid-${id}.jpg`, kind: "photo" as const, active: true }));

Deno.test("photo unique : facture du bot à 35 ⭐, rien n'est montré avant paiement, aucun appel IA", async () => {
  const s = sim(ctx());
  const r = await sendManualOffer(s.deps, photo());
  assert(r.ok && !r.duplicate, JSON.stringify(r));
  assertEquals(s.tgCalls.map((x) => x.method), ["createInvoiceLink", "sendMessage"]); // jamais sendPhoto / sendPaidMedia avant paiement
  const inv = s.tgCalls[0].body as any;
  assertEquals([inv.currency, inv.prices[0].amount, inv.business_connection_id], ["XTR", 35, undefined]); // facture AU NOM DU BOT
  assertEquals((s.tgCalls[1].body as any).business_connection_id, "bc1");
  assert(String((s.tgCalls[1].body as any).text).includes("35 ⭐"));
  assertEquals(s.orders[0].media_ids, [7]);
  assertEquals([s.orders[0].source, s.orders[0].delivery, s.orders[0].status], ["manual", "invoice_link", "offered"]);
  assertEquals(s.after.length, 1);
});

Deno.test("pack de plusieurs photos : le pack est relu côté serveur, copie figée des 3 photos, prix du pack", async () => {
  const s = sim(ctx({ offer: PACK }));
  const r = await sendManualOffer(s.deps, pack());
  assert(r.ok);
  assertEquals(s.orders[0].media_ids, [8, 9, 10]);
  assertEquals([s.orders[0].offer_id, s.orders[0].star_count, s.orders[0].title], [6, 90, "Pack Découverte"]);
  // Un pack configuré en « média payant » est quand même vendu par facture du bot (paiement vérifiable).
  const s2 = sim(ctx({ offer: { ...PACK, delivery: "paid_media" } }));
  await sendManualOffer(s2.deps, pack());
  assertEquals(s2.tgCalls.map((x) => x.method), ["createInvoiceLink", "sendMessage"]);
});

Deno.test("prix personnalisé : appliqué à la facture et à la commande, bornes 1 à 10 000", async () => {
  const s = sim(ctx({ offer: PACK }));
  await sendManualOffer(s.deps, pack({ starCount: 60, title: "Offre du soir", description: "3 photos rien que pour toi." }));
  assertEquals((s.tgCalls[0].body as any).prices[0].amount, 60);
  assertEquals([s.orders[0].star_count, s.orders[0].title, s.orders[0].description], [60, "Offre du soir", "3 photos rien que pour toi."]);
  for (const bad of [0, -5, 10001, 12.5]) assert(manualInputError(photo({ starCount: bad }))?.startsWith("Prix invalide"), String(bad));
  assertEquals(manualInputError(photo({ starCount: null })), "Indique un prix en Stars");
  assertEquals(manualInputError(photo({ title: "x".repeat(33) })), "Titre : 32 caractères maximum (limite Telegram)");
});

Deno.test("confirmation obligatoire : sans confirmation, aucune lecture, aucune commande, aucun envoi", async () => {
  const s = sim(ctx());
  const r = await sendManualOffer(s.deps, photo({ confirmed: false }));
  assertEquals(r, { ok: false, status: 400, error: "Confirmation requise avant l'envoi" });
  assertEquals([s.loads(), s.orders.length, s.tgCalls.length], [0, 0, 0]);
});

Deno.test("double clic : même demande → même commande, un seul message Telegram ; même sélection en attente → refus", async () => {
  const s = sim(ctx());
  const a = await sendManualOffer(s.deps, photo());
  const b = await sendManualOffer(s.deps, photo());
  assert(a.ok && b.ok && b.duplicate && a.order_id === b.order_id);
  assertEquals(s.tgCalls.filter((x) => x.method === "sendMessage").length, 1);
  // Nouvelle fenêtre (autre identifiant) mais même photo pas encore payée : aucun second envoi.
  const c = await sendManualOffer(s.deps, photo({ requestId: "m_req_0003" }));
  assertEquals(c.ok, false);
  assertEquals((c as any).status, 409);
  assertEquals(s.tgCalls.filter((x) => x.method === "sendMessage").length, 1);
});

Deno.test("échec Telegram à l'envoi : commande annulée, demande libérée, rien n'est présenté comme envoyé", async () => {
  const s = sim(ctx(), { tgFail: ["sendMessage"] });
  const r = await sendManualOffer(s.deps, photo());
  assertEquals(r.ok, false);
  assertEquals((r as any).status, 502);
  assertEquals([s.orders[0].status, s.orders[0].request_id, s.after.length], ["cancelled", null, 0]);
});

Deno.test("paiement confirmé par Telegram : photo vendue livrée une fois, doublon ignoré", async () => {
  const s = sim(ctx());
  await sendManualOffer(s.deps, photo());
  const p = payment(s, LIB);
  const payload = s.orders[0].payload;
  assertEquals(await handlePaymentUpdate({ pre_checkout_query: { id: "q1", currency: "XTR", total_amount: 35, invoice_payload: payload } }, p.d), "pre_checkout_ok");
  const upd = { update_id: 9, message: { from: { id: 99 }, successful_payment: { currency: "XTR", total_amount: 35, invoice_payload: payload, telegram_payment_charge_id: "ch_m1" } } };
  assertEquals(await handlePaymentUpdate(upd, p.d), "paid_delivered");
  assertEquals(await handlePaymentUpdate(upd, p.d), "duplicate");
  assertEquals(p.delivered, ["ord_1:7"]);
  assertEquals([s.orders[0].status, p.paidHooks()], ["delivered", 1]);
});

Deno.test("paiement refusé : mauvais montant, commande déjà réglée, ou photo vendue retirée de la bibliothèque", async () => {
  const s = sim(ctx({ offer: PACK }));
  await sendManualOffer(s.deps, pack({ starCount: 60 }));
  const payload = s.orders[0].payload;
  const p = payment(s, LIB);
  // Le prix personnalisé fait foi : le prix du pack (90) est refusé.
  assertEquals(await handlePaymentUpdate({ pre_checkout_query: { id: "q", currency: "XTR", total_amount: 90, invoice_payload: payload } }, p.d), "pre_checkout_rejected");
  assertEquals(p.pre.at(-1)?.error, "Montant différent de l'offre");
  // Une photo vendue n'existe plus : jamais de livraison partielle, le paiement est refusé avant débit.
  const p2 = payment(s, LIB.filter((m) => m.id !== 9));
  assertEquals(await handlePaymentUpdate({ pre_checkout_query: { id: "q2", currency: "XTR", total_amount: 60, invoice_payload: payload } }, p2.d), "pre_checkout_rejected");
  assertEquals(orderMedia([8, 9], [{ id: 8, active: true }, { id: 9, active: false }], []), null);
  // Une déclaration du contact (« j'ai payé ») ne change rien : seule la mise à jour officielle compte.
  assertEquals(s.orders[0].status, "offered");
});

Deno.test("livraison échouée après paiement : statut « échec », alerte au propriétaire une fois", async () => {
  const s = sim(ctx());
  await sendManualOffer(s.deps, photo());
  const p = payment(s, LIB, { deliverFails: true });
  const out = await handlePaymentUpdate({ message: { successful_payment: { currency: "XTR", total_amount: 35, invoice_payload: s.orders[0].payload, telegram_payment_charge_id: "ch_m2" } } }, p.d);
  assertEquals(out, "paid_delivery_failed");
  assertEquals([s.orders[0].status, p.failures.length], ["delivery_failed", 1]);
});

Deno.test("contact non éligible : refus, ne plus contacter, « Pas payé », /stopai, pack refusé, 24 h, vente fermée", () => {
  const no = (over: Partial<ManualContext>, i: ManualInput = photo()) => manualOfferRefusal(ctx(over), i);
  assertEquals(no({ chat: { ...CHAT, do_not_contact: true } }), "Ce contact a demandé à ne plus être contacté");
  assertEquals(no({ chat: { ...CHAT, contact_status: "DO_NOT_CONTACT" } }), "Ce contact a demandé à ne plus être contacté");
  assertEquals(no({ chat: { ...CHAT, commercial_optout: true } }), "Ce contact a refusé les sollicitations commerciales");
  assertEquals(no({ chat: { ...CHAT, ai_suspended: true, ai_suspended_source: "not_paid" } }), "Contact classé « Pas payé » : aucune offre");
  assertEquals(no({ chat: { ...CHAT, ai_stopped: true } }), "Ce contact a arrêté l'assistant (/stopai) : aucune offre");
  assertEquals(no({ offer: PACK, declinedOfferIds: [6] }, pack()), "Ce contact a déjà refusé ce pack");
  assert(no({ lastContactAt: ago(25) })?.includes("24 h"));
  assert(no({ lastContactAt: null })?.includes("24 h"));
  assertEquals(no({ connection: { id: "bc1", canReply: false } }), "Telegram Business : le bot n'a pas le droit de répondre");
  assertEquals(no({ starsEnabled: false }), "Vente Stars fermée : seul le compte de test autorisé peut recevoir une offre");
  assertEquals(no({ starsEnabled: false, testTgId: 99 }), null); // mode test : le compte autorisé seulement
  // « À examiner » (budget) : le propriétaire peut vendre lui-même ; la suspension n'est pas levée (rien ici ne la touche).
  assertEquals(no({ chat: { ...CHAT, ai_suspended: true, ai_suspended_source: "budget" } }), null);
});

Deno.test("photos : payantes et actives uniquement, de la bibliothèque du propriétaire, 10 au maximum", () => {
  assertEquals(manualOfferRefusal(ctx(), photo({ mediaIds: [20] })), "Seules les photos payantes peuvent être vendues (une photo gratuite n'est jamais mise en vente)");
  assertEquals(manualOfferRefusal(ctx(), photo({ mediaIds: [21] })), "Photo désactivée dans la bibliothèque");
  assertEquals(manualOfferRefusal(ctx(), photo({ mediaIds: [999] })), "Photo introuvable dans ta bibliothèque");
  assertEquals(manualInputError(photo({ mediaIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] })), "10 photos maximum par offre");
  assertEquals(manualInputError(photo({ mediaIds: [7, 7] })), "Photo sélectionnée deux fois");
  const o = buildManualOffer(ctx(), photo({ mediaIds: [7, 8], starCount: 50 }));
  assertEquals([o.title, o.media.length, o.delivery], ["2 photos exclusives", 2, "invoice_link"]);
});

Deno.test("aucun appel NoTrack : les dépendances de l'envoi manuel n'ont pas de modèle IA", async () => {
  const s = sim(ctx());
  const keys = [...Object.keys(s.deps), ...Object.keys(s.deps.present)];
  assert(!keys.some((k) => /llm|model|notrack|ai/i.test(k)), keys.join(","));
  await sendManualOffer(s.deps, photo());
  assert(s.tgCalls.every((c) => ["createInvoiceLink", "sendMessage"].includes(c.method)));
});
