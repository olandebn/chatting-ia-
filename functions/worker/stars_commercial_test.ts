// Catalogue commercial Telegram Stars : choix de la bonne offre, offres incomplètes, paiement officiel, livraison unique.
// Tout est simulé : aucun envoi Telegram, aucun achat réel.
// deno test functions/worker/stars_commercial_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { decideTurn, type TurnState } from "./engine.ts";
import type { Msg } from "./understand.ts";
import type { CommercialState } from "./commercial.ts";
import { chooseStarOffer, handlePaymentUpdate, offerSellable, type PaymentDeps, presentStarsOffer, requestedPhotoCount, type StarOffer, type StarOrder } from "./stars.ts";

const T0 = Date.parse("2026-12-07T12:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const contact = (text: string, s = 0): Msg => ({ role: "contact", text, at: at(s) });
const ai = (text: string, s = -60): Msg => ({ role: "ai", text, at: at(s) });

const offer = (id: number, title: string, star_count: number, n: number, over: Partial<StarOffer> = {}): StarOffer => ({
  id, title, description: `${n} photo(s) livrées dans la conversation après paiement.`, star_count, delivery: "invoice_link", active: true, adult_only: false,
  required_media: n, media: Array.from({ length: n }, (_, i) => ({ id: id * 100 + i, ref: `u1/catalog/${id}-${i}.jpg`, kind: "photo" as const })), ...over,
});
// Catalogue demandé : 35 / 90 / 190 / 290 Stars pour 1 / 3 / 7 / 12 photos.
const CATALOG = [offer(4, "Pack VIP", 290, 12), offer(1, "Photo exclusive", 35, 1), offer(3, "Pack Premium", 190, 7), offer(2, "Pack Découverte", 90, 3)];
const ACTIVE: CommercialState = { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] };

function state(over: Partial<TurnState> = {}): TurnState {
  const batch = over.batch ?? [contact("salut")];
  return {
    mode: "auto", batch, recent: over.recent ?? [contact("salut", -120), ai("Coucou !"), ...batch], freeMediaEnabled: true, catalog: [], deliveries: [],
    declined: false, now: T0, random: () => 0, underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
    commercial: ACTIVE, offerPending: false, lastOfferId: null, starsEnabled: true, starOffers: CATALOG, termsLine: "Elyna est une créatrice virtuelle assistée par une IA.",
    ...over,
  };
}
const starsAction = (s: TurnState) => decideTurn(s).actions.find((a) => a.type === "PRESENT_STARS_OFFER") as { offer_id: number } | undefined;

Deno.test("choix de l'offre : prix ou photo → photo à l'unité, nombre de photos → plus petite offre suffisante, pack nommé → ce pack", () => {
  const pick = (t: string) => chooseStarOffer(CATALOG, t)?.title;
  assertEquals(pick("c'est combien ?"), "Photo exclusive");
  assertEquals(pick("je veux une photo"), "Photo exclusive");
  assertEquals(pick("t'as des packs ?"), "Pack Découverte");
  assertEquals(pick("envoie moi 3 photos"), "Pack Découverte");
  assertEquals(pick("trois photos stp"), "Pack Découverte");
  assertEquals(pick("je veux 5 photos"), "Pack Premium");
  assertEquals(pick("20 photos"), "Pack VIP"); // au-delà du plus grand pack : le plus grand
  assertEquals(pick("le pack VIP c'est combien"), "Pack VIP");
  assertEquals(pick("premium ?"), "Pack Premium");
  assertEquals(pick("le pack découverte"), "Pack Découverte");
  assertEquals(requestedPhotoCount("j'ai 25 ans"), null); // un âge n'est pas un nombre de photos
  assertEquals(chooseStarOffer([], "prix ?"), null);
});

Deno.test("offre incomplète, réservée aux adultes ou trop grande : jamais vendable", () => {
  for (const o of CATALOG) assertEquals(offerSellable(o), null, o.title);
  const incomplete = { ...CATALOG[0], media: CATALOG[0].media.slice(0, 11) };
  assert(offerSellable(incomplete)?.includes("incomplète"));
  assert(offerSellable({ ...CATALOG[1], adult_only: true })?.includes("adultes"));
  assert(offerSellable({ ...CATALOG[1], active: false }));
  const big = offer(9, "Trop", 500, 21);
  assert(offerSellable(big));
  // Média payant Telegram : 10 éléments maximum ; le pack VIP (12) ne peut être livré que par lien de facture.
  assert(offerSellable({ ...CATALOG[0], delivery: "paid_media" })?.includes("10 médias"));
});

Deno.test("demande de prix : la bonne offre du catalogue, sans appel IA", () => {
  assertEquals(starsAction(state({ batch: [contact("c'est combien tes photos ?")] }))?.offer_id, 1);
  assertEquals(starsAction(state({ batch: [contact("combien pour 3 photos ?")] }))?.offer_id, 2);
  assertEquals(starsAction(state({ batch: [contact("je veux acheter le pack VIP")] }))?.offer_id, 4);
  // Une offre incomplète n'est jamais choisie, même nommée.
  const cat = CATALOG.map((o) => o.id === 4 ? { ...o, media: o.media.slice(0, 2) } : o);
  assert(starsAction(state({ starOffers: cat, batch: [contact("je veux acheter le pack VIP")] }))?.offer_id !== 4);
});

Deno.test("photo demandée sans photo gratuite possible → offre Stars ; jamais après refus, minorité ou vente coupée", () => {
  const ask = [contact("envoie moi une photo stp")];
  // Aucune photo gratuite dans le catalogue : l'offre « Photo exclusive » est présentée.
  const p = decideTurn(state({ batch: ask }));
  assertEquals((p.actions.find((a) => a.type === "PRESENT_STARS_OFFER") as any)?.offer_id, 1);
  assert(!p.actions.some((a) => a.type === "SEND_FREE_PHOTO"));
  // Une photo gratuite disponible part d'abord (aucune offre).
  const free = [{ id: 1, ref: "u1/catalog/free.jpg", kind: "photo" as const, tier: "free" as const, label: "selfie" }];
  const p2 = decideTurn(state({ batch: ask, catalog: free }));
  assert(p2.actions.some((a) => a.type === "SEND_FREE_PHOTO"));
  assert(!p2.actions.some((a) => a.type === "PRESENT_STARS_OFFER"));
  // Refus commercial, « ne plus contacter », refus récent, minorité suspectée, vente désactivée : aucune offre.
  assertEquals(starsAction(state({ batch: ask, commercial: { ...ACTIVE, optout: true, status: "COMMERCIAL_OPTOUT" } })), undefined);
  assertEquals(starsAction(state({ batch: ask, commercial: { ...ACTIVE, doNotContact: true, status: "DO_NOT_CONTACT" } })), undefined);
  assertEquals(starsAction(state({ batch: ask, declined: true })), undefined);
  assertEquals(starsAction(state({ batch: ask, underageHistory: true })), undefined);
  assertEquals(starsAction(state({ batch: ask, starsEnabled: false })), undefined);
  // Offre déjà refusée par ce contact : on ne la représente pas.
  assert(starsAction(state({ batch: ask, commercial: { ...ACTIVE, declinedOfferIds: [1] } }))?.offer_id !== 1);
});

// ---------- Paiement : lien de facture du bot, preuve officielle, livraison unique ----------
function payStore(o: StarOffer) {
  const orders = new Map<string, StarOrder & { user_id: string; tg_chat_id: number; connection_id: string | null; offer_active: boolean; media: StarOffer["media"] }>();
  const charges = new Set<string>();
  const sent = new Map<string, number>(); // photo → nombre d'envois
  const prechecks: { ok: boolean; error?: string }[] = [];
  let activeOffer = true;
  const deps: PaymentDeps = {
    async findOrder(payload) { const x = [...orders.values()].find((y) => y.payload === payload); return x ? { ...x, offer_active: activeOffer } : null; },
    async recordEvent(e) { if (e.charge_id && e.kind === "successful_payment") { if (charges.has(e.charge_id)) return false; charges.add(e.charge_id); } return true; },
    async markPaid(id, charge) { const x = orders.get(id)!; if (!["offered", "cancelled"].includes(x.status)) return false; x.status = "paid"; x.telegram_payment_charge_id = charge; return true; },
    async markDelivered(id) { orders.get(id)!.status = "delivered"; },
    async markDeliveryFailed(id) { orders.get(id)!.status = "delivery_failed"; },
    async markRefunded(id) { orders.get(id)!.status = "refunded"; },
    async deliver(order) { for (const m of order.media) { if (sent.has(m.ref)) continue; sent.set(m.ref, 1); } },
    async answerPreCheckout(_id, ok, error) { prechecks.push({ ok, error }); },
    async onPaid() {},
  };
  return {
    orders, sent, prechecks, deps, setActive: (v: boolean) => { activeOffer = v; },
    open(payload: string) { const id = `o-${orders.size + 1}`; orders.set(id, { id, chat_id: 12, offer_id: o.id, payload, delivery: o.delivery, star_count: o.star_count, status: "offered", user_id: "u1", tg_chat_id: 5935999062, connection_id: "bc", offer_active: true, media: o.media }); return orders.get(id)!; },
  };
}

Deno.test("pack de 7 photos : facture du bot, pré-validation stricte, livraison des 7 photos une seule fois", async () => {
  const premium = CATALOG.find((o) => o.id === 3)!;
  // Présentation : lien de facture créé au nom du bot (pas de business_connection_id), envoyé dans la discussion Business.
  const calls: { method: string; body: Record<string, unknown> }[] = [];
  const st = payStore(premium);
  let payload = "";
  const r = await presentStarsOffer({
    connectionId: "bc", tgChatId: 5935999062, mediaUrl: async (ref) => `https://signed/${ref}`,
    tg: async (method, body) => { calls.push({ method, body }); return method === "createInvoiceLink" ? "https://t.me/$inv" : { message_id: 77 }; },
    openOrder: async (_o, p) => { payload = p; return st.open(p); }, setOrderMessage: async () => {}, cancelOrder: async () => {},
  }, premium, "Elyna est une créatrice virtuelle assistée par une IA.");
  assert(r.ok);
  const inv = calls.find((c) => c.method === "createInvoiceLink")!;
  assert(!("business_connection_id" in inv.body));
  assertEquals(inv.body.currency, "XTR");
  assertEquals(inv.body.prices, [{ label: "Pack Premium", amount: 190 }]);
  assert(!calls.some((c) => c.method === "sendPhoto" || c.method === "sendPaidMedia"), "aucune photo avant paiement");
  // Conditions (nature virtuelle comprise) affichées une fois, sur l'écran de paiement Telegram, avant la transaction.
  assert(String(inv.body.description).includes("créatrice virtuelle"), "transparence avant la transaction");
  assert(!String(calls.find((c) => c.method === "sendMessage")!.body.text).includes("créatrice virtuelle"), "pas de répétition dans la discussion");

  // Pré-validation : montant ou devise différents → refus ; offre devenue incomplète (désactivée) → refus.
  await handlePaymentUpdate({ update_id: 1, pre_checkout_query: { id: "a", currency: "XTR", total_amount: 1, invoice_payload: payload } }, st.deps);
  await handlePaymentUpdate({ update_id: 2, pre_checkout_query: { id: "b", currency: "EUR", total_amount: 190, invoice_payload: payload } }, st.deps);
  st.setActive(false);
  await handlePaymentUpdate({ update_id: 3, pre_checkout_query: { id: "c", currency: "XTR", total_amount: 190, invoice_payload: payload } }, st.deps);
  st.setActive(true);
  await handlePaymentUpdate({ update_id: 4, pre_checkout_query: { id: "d", currency: "XTR", total_amount: 190, invoice_payload: payload } }, st.deps);
  assertEquals(st.prechecks.map((p) => p.ok), [false, false, false, true]);
  assertEquals([...st.orders.values()][0].status, "offered", "la pré-validation ne paie rien");

  // Déclaration du client : aucun effet.
  assertEquals(await handlePaymentUpdate({ update_id: 5, business_message: { text: "c'est payé !" } }, st.deps), "ignored");
  assertEquals(st.sent.size, 0);

  // Paiement officiel (successful_payment) → payé puis livré : 7 photos, une fois chacune.
  const pay = { update_id: 6, message: { from: { id: 5935999062 }, successful_payment: { currency: "XTR", total_amount: 190, invoice_payload: payload, telegram_payment_charge_id: "ch_1" } } };
  assertEquals(await handlePaymentUpdate(pay, st.deps), "paid_delivered");
  assertEquals(st.sent.size, 7);
  // Même mise à jour renvoyée par Telegram : doublon, rien de plus.
  assertEquals(await handlePaymentUpdate({ ...pay, update_id: 7 }, st.deps), "duplicate");
  assertEquals(st.sent.size, 7);
  assertEquals([...st.orders.values()][0].status, "delivered");
  // Paiement inconnu (payload étranger) : rien n'est livré.
  assertEquals(await handlePaymentUpdate({ update_id: 8, message: { successful_payment: { currency: "XTR", total_amount: 190, invoice_payload: "o_inconnu", telegram_payment_charge_id: "ch_2" } } }, st.deps), "unknown");
  assertEquals(st.sent.size, 7);
});

Deno.test("paiement abandonné ou remboursé : aucune livraison ; remboursement enregistré", async () => {
  const one = CATALOG.find((o) => o.id === 1)!;
  const st = payStore(one);
  const o = st.open("o_abandon_00000001");
  // Abandon : aucune mise à jour de paiement n'arrive → la commande reste en attente, rien n'est livré.
  assertEquals(o.status, "offered");
  assertEquals(st.sent.size, 0);
  // Remboursement signalé par Telegram.
  const o2 = st.open("o_rembourse_000002");
  await handlePaymentUpdate({ update_id: 1, message: { successful_payment: { currency: "XTR", total_amount: 35, invoice_payload: o2.payload, telegram_payment_charge_id: "ch_r" } } }, st.deps);
  assertEquals(await handlePaymentUpdate({ update_id: 2, message: { refunded_payment: { currency: "XTR", total_amount: 35, invoice_payload: o2.payload, telegram_payment_charge_id: "ch_r" } } }, st.deps), "refunded");
  assertEquals(st.orders.get(o2.id)!.status, "refunded");
});
