// Tests Telegram Stars, refus commerciaux et économies IA.
// Telegram, la base et l'IA sont simulés : aucun achat réel, aucun envoi à un vrai contact, aucun appel réseau.
// deno test functions/worker/stars_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type ActionLog, type Deps, runTurn, type StatusEvent, TelegramSendError, type TurnState } from "./engine.ts";
import type { Msg } from "./understand.ts";
import { type CommercialState, detectDoNotContact, detectRefusal, isAckOnly, nextStatus } from "./commercial.ts";
import { handlePaymentUpdate, isAuthorizedTestChat, manualTestSendRefusal, matchStarTransactions, type PaymentDeps, paymentDiagnostic, presentStarsOffer, type ReconOrder, starsActiveFor, type StarOffer, type StarOrder } from "./stars.ts";
import { circuitAfter, circuitAllows, costUsd, parsePrice, type ProviderState } from "./budget.ts";

const T0 = Date.parse("2026-12-06T20:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const contact = (text: string, s = 0): Msg => ({ role: "contact", text, at: at(s) });
const ai = (text: string, s = -60): Msg => ({ role: "ai", text, at: at(s) });

const OFFER: StarOffer = {
  id: 7, title: "Pack Soirée", description: "5 photos inédites en haute qualité.", star_count: 250, delivery: "paid_media",
  active: true, adult_only: false, media: [{ id: 11, ref: "u1/catalog/a.jpg", kind: "photo" }, { id: 12, ref: "u1/catalog/b.jpg", kind: "photo" }],
};
const PACK: StarOffer = { ...OFFER, id: 8, title: "Pack Week-end", delivery: "invoice_link" };
const ACTIVE: CommercialState = { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] };

function state(over: Partial<TurnState> = {}): TurnState {
  const batch = over.batch ?? [contact("salut")];
  return {
    mode: "auto", batch, recent: over.recent ?? [ai("Coucou toi"), ...batch], freeMediaEnabled: false, catalog: [], deliveries: [],
    declined: false, now: T0, random: () => 0, underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
    commercial: ACTIVE, offerPending: false, lastOfferId: null, starsEnabled: true, starOffers: [OFFER], termsLine: "Conditions : /terms",
    ...over,
  };
}

// ---------- Simulation Telegram (enregistre les appels, ne contacte personne) ----------
type TgCall = { method: string; body: Record<string, unknown> };
function fakeTelegram(fail: string[] = []) {
  let mid = 500;
  const calls: TgCall[] = [];
  return {
    calls,
    async tg(method: string, body: Record<string, unknown>) {
      calls.push({ method, body });
      if (fail.includes(method)) throw new TelegramSendError(`Telegram ${method} : Bad Request`, true);
      if (method === "createInvoiceLink") return "https://t.me/$fake-invoice";
      return { message_id: ++mid };
    },
  };
}

// ---------- Simulation de la base (commandes, événements, statuts) ----------
function fakeStore() {
  const orders = new Map<string, StarOrder & { user_id: string; tg_chat_id: number; connection_id: string | null }>();
  const events: { kind: string; charge: string | null }[] = [];
  const delivered: string[] = [];
  const store = {
    orders, events, delivered, preChecks: [] as { ok: boolean; error?: string }[], paidHooks: 0,
    declines: [] as { scope: string; kind: string; offer_id: number | null }[],
    statuses: [] as StatusEvent[],
    chat: { status: "ACTIVE" as CommercialState["status"], optout: false, dnc: false },
    openOrder(offer: StarOffer, payload: string): StarOrder | "already_open" {
      for (const o of orders.values()) if (o.offer_id === offer.id && o.status === "offered") return "already_open";
      const o = { id: `ord_${orders.size + 1}`, chat_id: 1, offer_id: offer.id, payload, delivery: offer.delivery, star_count: offer.star_count, status: "offered" as const, user_id: "u1", tg_chat_id: 99, connection_id: "bc1" };
      orders.set(o.id, o);
      return o;
    },
    payment(deliverFails = false): PaymentDeps {
      return {
        async findOrder(payload) {
          const o = [...orders.values()].find((x) => x.payload === payload);
          return o ? { ...o, offer_active: true, media: OFFER.media } : null;
        },
        async recordEvent(e) {
          if (e.charge_id && events.some((x) => x.kind === e.kind && x.charge === e.charge_id)) return false; // index unique
          events.push({ kind: e.kind, charge: e.charge_id }); return true;
        },
        async markPaid(id, charge) {
          const o = orders.get(id)!;
          if (!["offered", "cancelled"].includes(o.status)) return false; // passage unique
          o.status = "paid"; o.telegram_payment_charge_id = charge; return true;
        },
        async markDelivered(id) { orders.get(id)!.status = "delivered"; },
        async markDeliveryFailed(id) { orders.get(id)!.status = "delivery_failed"; },
        async markRefunded(id) { orders.get(id)!.status = "refunded"; },
        async deliver(o) { if (deliverFails) throw new Error("Telegram sendPhoto : Bad Request"); for (const m of o.media) delivered.push(`${o.id}:${m.id}`); },
        async answerPreCheckout(_id, ok, error) { store.preChecks.push({ ok, error }); },
        async onPaid() { store.paidHooks++; },
      };
    },
  };
  return store;
}

type Mock = Deps & { sent: string[]; logs: ActionLog[]; tracked: string[]; llmCalls: number; presented: number };
function mock(store: ReturnType<typeof fakeStore>, tgSim = fakeTelegram(), opts: { llm?: () => string } = {}): Mock {
  let mid = 100;
  const m: Mock = {
    replyId: 42, sent: [], logs: [], tracked: [], llmCalls: 0, presented: 0,
    async llm() { m.llmCalls++; return opts.llm ? opts.llm() : "Tranquille, et toi ta journée ?"; },
    async offer() { return null; },
    async sendText(t) { m.sent.push(t); return { message_id: ++mid }; },
    async sendMedia() { throw new Error("aucun média gratuit dans ces tests"); },
    async reserve() { return true; },
    async log(e) { m.logs.push(e); },
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(k) { m.tracked.push(k); },
    async sleep() {},
    async recordRefusal(r) {
      store.declines.push(r);
      if (r.scope !== "offer") store.chat.optout = true;
      if (r.scope === "all") store.chat.dnc = true;
      let cancelled = 0;
      for (const o of store.orders.values()) if (o.status === "offered" && o.delivery === "invoice_link") { o.status = "cancelled"; cancelled++; }
      return { cancelled };
    },
    async setStatus(ev) { store.statuses.push(ev); store.chat.status = nextStatus(store.chat.status, ev) ?? store.chat.status; },
    // V6 « Pas payé » : comme la RPC suspend_ai_not_paid (catégorie NOT_PAID, sans sollicitation, IA suspendue).
    async suspendAI() { if (!store.chat.dnc) store.chat.status = "NOT_PAID" as CommercialState["status"]; store.chat.optout = true; return { cancelled: 0 }; },
    async presentStars(offer) {
      m.presented++;
      return await presentStarsOffer({
        connectionId: "bc1", tgChatId: 99, tg: tgSim.tg,
        async mediaUrl(ref) { return `https://signed.example/${ref}`; },
        async openOrder(o, p) { return store.openOrder(o, p); },
        async setOrderMessage() {},
        async cancelOrder(id) { store.orders.get(id)!.status = "cancelled"; },
      }, offer, "Conditions : /terms");
    },
  };
  return m;
}
// Recharge l'état commercial « depuis la base » (comme après un redémarrage du worker).
const fromStore = (s: ReturnType<typeof fakeStore>): CommercialState => ({
  status: s.chat.status, optout: s.chat.optout || s.chat.dnc, doNotContact: s.chat.dnc,
  declinedOfferIds: s.declines.filter((d) => d.scope === "offer" && d.offer_id).map((d) => d.offer_id!),
});

// ================= Les 10 tests exigés =================

Deno.test("1. le client accepte une offre → paiement Stars disponible (prix et description affichés avant l'achat)", async () => {
  const store = fakeStore(); const tgSim = fakeTelegram(); const m = mock(store, tgSim);
  const r = await runTurn(m, state({ batch: [contact("ok je veux acheter, c'est combien ton pack ?")] }));
  assertEquals(r.outcome, "sent");
  assertEquals(m.llmCalls, 0); // présentation déterministe : aucun appel IA
  const paid = tgSim.calls.find((c) => c.method === "sendPaidMedia")!;
  assert(paid, "sendPaidMedia appelé");
  assertEquals(paid.body.business_connection_id, "bc1");
  assertEquals(paid.body.star_count, 250);
  assertEquals((paid.body.media as unknown[]).length, 2);
  assert(String(paid.body.caption).includes("250 ⭐") && String(paid.body.caption).includes("5 photos inédites"));
  const order = [...store.orders.values()][0];
  assertEquals(paid.body.payload, order.payload);
  assertEquals(order.status, "offered"); // rien n'est livré : Telegram garde le média flouté jusqu'au paiement
  assert(store.statuses.includes("explicit_interest"));
  assert(m.logs.some((l) => l.action === "PRESENT_STARS_OFFER" && l.status === "executed"));
  // Pack livré après paiement : lien de facture XTR (sendInvoice n'existe pas en Business).
  const store2 = fakeStore(); const tg2 = fakeTelegram(); const m2 = mock(store2, tg2);
  await runTurn(m2, state({ starOffers: [PACK], batch: [contact("je veux acheter le pack")] }));
  const inv = tg2.calls.find((c) => c.method === "createInvoiceLink")!;
  assertEquals(inv.body.currency, "XTR");
  assertEquals(inv.body.prices, [{ label: "Pack Week-end", amount: 250 }]);
  // Lien créé au nom du BOT (pas du compte Business) : Telegram confirme alors le paiement au bot.
  assert(!("business_connection_id" in inv.body), "le lien de facture ne doit pas être créé au nom du compte Business");
  const sent = tg2.calls.find((c) => c.method === "sendMessage" && JSON.stringify(c.body.reply_markup ?? {}).includes("fake-invoice"))!;
  assert(!!sent.body.business_connection_id, "le lien est bien envoyé dans la discussion Business");
  assert(tg2.calls.some((c) => c.method === "sendMessage" && JSON.stringify(c.body.reply_markup).includes("https://t.me/$fake-invoice")));
  assert(!tg2.calls.some((c) => c.method === "sendPhoto"), "aucun contenu avant paiement");
});

Deno.test("2. le client paie → transaction enregistrée et contenu livré", async () => {
  const store = fakeStore();
  const o = store.openOrder(PACK, "o_test_payload_1") as StarOrder;
  const pre = await handlePaymentUpdate({ update_id: 1, pre_checkout_query: { id: "pc1", currency: "XTR", total_amount: 250, invoice_payload: o.payload } }, store.payment());
  assertEquals(pre, "pre_checkout_ok");
  assertEquals(store.preChecks[0].ok, true);
  assertEquals(store.delivered.length, 0); // pré-validation ≠ paiement : rien n'est livré
  const out = await handlePaymentUpdate({ update_id: 2, message: { from: { id: 5 }, successful_payment: { currency: "XTR", total_amount: 250, invoice_payload: o.payload, telegram_payment_charge_id: "ch_1" } } }, store.payment());
  assertEquals(out, "paid_delivered");
  assertEquals(store.orders.get(o.id)!.status, "delivered");
  assertEquals(store.orders.get(o.id)!.telegram_payment_charge_id, "ch_1");
  assert(store.events.some((e) => e.kind === "successful_payment" && e.charge === "ch_1"));
  assertEquals(store.delivered, [`${o.id}:11`, `${o.id}:12`]);
  assertEquals(store.paidHooks, 1); // statut CUSTOMER + notification du propriétaire
  // Média payant (sendPaidMedia) : Telegram débloque, la vente est enregistrée via purchased_paid_media.
  const o2 = store.openOrder(OFFER, "o_test_payload_2") as StarOrder;
  assertEquals(await handlePaymentUpdate({ update_id: 3, purchased_paid_media: { from: { id: 5 }, paid_media_payload: o2.payload } }, store.payment()), "paid_by_telegram");
  assertEquals(store.orders.get(o2.id)!.status, "delivered");
});

Deno.test("3. le paiement échoue → aucun contenu livré", async () => {
  const store = fakeStore();
  const o = store.openOrder(PACK, "o_test_payload_3") as StarOrder;
  // Montant falsifié, mauvaise devise, commande inconnue : refus à la pré-validation.
  assertEquals(await handlePaymentUpdate({ pre_checkout_query: { id: "a", currency: "XTR", total_amount: 1, invoice_payload: o.payload } }, store.payment()), "pre_checkout_rejected");
  assertEquals(await handlePaymentUpdate({ pre_checkout_query: { id: "b", currency: "EUR", total_amount: 250, invoice_payload: o.payload } }, store.payment()), "pre_checkout_rejected");
  assertEquals(await handlePaymentUpdate({ pre_checkout_query: { id: "c", currency: "XTR", total_amount: 250, invoice_payload: "o_inconnu_xxxx" } }, store.payment()), "pre_checkout_rejected");
  assert(store.preChecks.every((p) => !p.ok && p.error));
  // Le contact affirme avoir payé, sans événement Telegram : rien.
  const m = mock(store);
  const r = await runTurn(m, state({ batch: [contact("c'est bon j'ai payé")] }));
  assert(!r.plan.actions.some((a) => a.type === "SEND_PAID_MEDIA"));
  assertEquals(store.delivered.length, 0);
  assertEquals(store.orders.get(o.id)!.status, "offered");
  // Paiement confirmé mais envoi Telegram en échec : marqué « delivery_failed », jamais « delivered ».
  const out = await handlePaymentUpdate({ message: { successful_payment: { currency: "XTR", total_amount: 250, invoice_payload: o.payload, telegram_payment_charge_id: "ch_3" } } }, store.payment(true));
  assertEquals(out, "paid_delivery_failed");
  assertEquals(store.orders.get(o.id)!.status, "delivery_failed");
  // Présentation impossible (Telegram refuse) : l'offre ouverte est annulée, aucun prix inventé.
  const store2 = fakeStore(); const m2 = mock(store2, fakeTelegram(["sendPaidMedia"]));
  await runTurn(m2, state({ batch: [contact("c'est combien ?")] }));
  assertEquals([...store2.orders.values()][0].status, "cancelled");
});

Deno.test("4. le client refuse → refus enregistré, aucune relance commerciale", async () => {
  for (const phrase of ["Non merci", "Je ne veux pas payer", "J'ai pas d'argent", "Trop cher", "Je n'achète pas", "Laisse tomber"]) {
    assert(detectRefusal(phrase, true), `refus non détecté : ${phrase}`);
  }
  assertEquals(detectRefusal("Trop cher", true)!.scope, "offer");           // ferme l'offre concernée
  assertEquals(detectRefusal("Je ne veux pas payer", false)!.scope, "commercial"); // coupe toutes les sollicitations
  assertEquals(detectRefusal("j'ai pas d'argent", false)!.kind, "no_money");
  assertEquals(detectRefusal("non merci", false), null); // sans offre en cours, « non merci » n'est pas un refus commercial

  const store = fakeStore(); store.openOrder(PACK, "o_open_invoice_1");
  const m = mock(store);
  const r = await runTurn(m, state({ offerPending: true, lastOfferId: 8, batch: [contact("non je veux pas payer")] }));
  assertEquals(m.llmCalls, 0);                               // aucune génération pour convaincre
  assertEquals(m.presented, 0);
  assertEquals(m.sent.length, 0);                            // V6 « Pas payé » : l'IA se tait, le propriétaire reprend la main
  assertEquals(store.declines[0].scope, "commercial");
  assertEquals(store.chat.status, "NOT_PAID");
  assert(m.logs.some((l) => l.action === "SUSPEND_AI"));
  assertEquals([...store.orders.values()][0].status, "cancelled"); // facture ouverte annulée
  assert(m.logs.some((l) => l.action === "RECORD_REFUSAL" && (l.detail as any).cancelled === 1));
  assert(m.tracked.includes("ai_call_avoided"));
  // Ensuite : une question vague sur du contenu ne déclenche aucune offre.
  const m2 = mock(store);
  const r2 = await runTurn(m2, state({ commercial: fromStore(store), batch: [contact("t'as du contenu exclusif ?")] }));
  assertEquals(m2.presented, 0);
  assert(!r2.plan.wantsOffer && !r2.plan.starsOffer);
  assert(r2.plan.guidance.some((g) => /Ne parle ni de prix/.test(g)));
  // « Trop cher » ferme l'offre concernée seulement.
  const s3 = fakeStore(); const m3 = mock(s3);
  await runTurn(m3, state({ offerPending: true, lastOfferId: 7, batch: [contact("trop cher")] }));
  assertEquals(s3.declines[0], { scope: "offer", kind: "too_expensive", offer_id: 7 });
  const r3 = await runTurn(mock(s3), state({ commercial: fromStore(s3), batch: [contact("c'est combien ?")] }));
  assert(!r3.plan.starsOffer || r3.plan.starsOffer.id !== 7, "l'offre refusée n'est pas représentée");
  assert(r.plan.context === "refusal");
});

Deno.test("5. le client écrit après un refus → conversation normale, sans proposition commerciale", async () => {
  const store = fakeStore(); store.chat = { status: "COMMERCIAL_OPTOUT", optout: true, dnc: false };
  const m = mock(store);
  const r = await runTurn(m, state({ commercial: fromStore(store), batch: [contact("tu fais quoi ce soir ?")] }));
  assertEquals(r.outcome, "sent");
  assertEquals(m.llmCalls, 1);
  assertEquals(m.presented, 0);
  assert(r.plan.guidance.some((g) => /Ne parle ni de prix/.test(g)));
  // Une nouvelle demande explicite rouvre les propositions (et seulement elle).
  const m2 = mock(store);
  const r2 = await runTurn(m2, state({ commercial: fromStore(store), batch: [contact("bon finalement je veux acheter, c'est combien ?")] }));
  assertEquals(r2.plan.statusEvent, "optin");
  assertEquals(m2.presented, 1);
});

Deno.test("6. « ne me contacte plus » → arrêt des messages automatiques, préférence persistante", async () => {
  assert(detectDoNotContact("Ne me contacte plus"));
  assert(detectDoNotContact("stop arrête de m'écrire"));
  assert(!detectDoNotContact("je ne contacte plus mon ex"));
  const store = fakeStore();
  const m = mock(store);
  const r = await runTurn(m, state({ batch: [contact("ne me contacte plus")] }));
  assertEquals(m.llmCalls, 0);
  assertEquals(m.sent.length, 1); // une seule confirmation courte
  assert(store.chat.dnc && store.chat.optout);
  assertEquals(store.chat.status, "DO_NOT_CONTACT");
  assertEquals(r.plan.refusal!.scope, "all");
  // Un simple « ok merci » ensuite : aucune réponse, aucun appel IA.
  assert(isAckOnly("ok merci 👍"));
  const m2 = mock(store);
  const r2 = await runTurn(m2, state({ commercial: fromStore(store), batch: [contact("ok merci")] }));
  assertEquals(r2.outcome, "skipped");
  assertEquals(m2.sent.length + m2.llmCalls, 0);
  assert(m2.tracked.includes("ai_call_avoided"));
  // S'il reprend volontairement la conversation, il reçoit une réponse, sans aucune offre.
  const m3 = mock(store);
  const r3 = await runTurn(m3, state({ commercial: fromStore(store), batch: [contact("au fait tu as passé une bonne journée ?")] }));
  assertEquals(r3.outcome, "sent");
  assertEquals(m3.presented, 0);
});

Deno.test("7. plusieurs messages successifs → une seule génération IA", async () => {
  const store = fakeStore(); const m = mock(store);
  const batch = [contact("salut", 0), contact("ça va ?", 1), contact("tu fais quoi", 2), contact("??", 3)];
  const r = await runTurn(m, state({ batch, recent: [ai("Coucou"), ...batch] }));
  assertEquals(r.outcome, "sent");
  assertEquals(m.llmCalls, 1);
  assertEquals(m.sent.length, 1);
});

Deno.test("8. NoTrack sans crédit → aucune boucle de nouvelles tentatives coûteuses", () => {
  // 24 h de messages entrants (un par minute) pendant une panne de crédit : on compte les appels réellement faits.
  let st: ProviderState | null = null;
  let calls = 0;
  for (let minute = 0; minute < 24 * 60; minute++) {
    const now = T0 + minute * 60_000;
    if (!circuitAllows(st, now).ok) continue; // pas d'appel : la réponse attend, rien n'est facturé
    calls++;
    st = circuitAfter(st, "no_credit", now);  // 402 : le disjoncteur s'ouvre (30 min, 1 h, 2 h, 4 h, 6 h…)
  }
  assert(calls <= 8, `${calls} appels en 24 h au lieu de 1 440`);
  // Le crédit revient : le disjoncteur se referme au premier succès.
  st = circuitAfter(st, "ok", T0);
  assertEquals(circuitAllows(st, T0).ok, true);
  // Un refus de contenu ou une limite de débit n'ouvrent pas le disjoncteur global.
  assertEquals(circuitAfter(null, "content_refused", T0).open_until, null);
  // Coût mesuré uniquement avec un tarif configuré.
  assertEquals(costUsd(1000, 500, null), null);
  assertEquals(costUsd(1_000_000, 1_000_000, parsePrice("0.8/4")), 4.8);
});

Deno.test("9. redémarrage du worker → préférences de refus conservées", async () => {
  const store = fakeStore();
  await runTurn(mock(store), state({ batch: [contact("j'ai pas d'argent, je n'achète rien")] }));
  // Nouveau processus : aucun état en mémoire, tout est relu depuis la base.
  const reloaded = fromStore(store);
  assertEquals(reloaded.optout, true);
  assertEquals(reloaded.status, "NOT_PAID");
  const m = mock(store);
  const r = await runTurn(m, state({ commercial: reloaded, offerPending: false, batch: [contact("t'as des trucs privés ?")] }));
  assertEquals(m.presented, 0);
  assert(!r.plan.starsOffer && !r.plan.wantsOffer);
});

Deno.test("10. deux webhooks identiques → aucune double livraison", async () => {
  const store = fakeStore();
  const o = store.openOrder(PACK, "o_test_payload_10") as StarOrder;
  const upd = { update_id: 77, message: { from: { id: 5 }, successful_payment: { currency: "XTR", total_amount: 250, invoice_payload: o.payload, telegram_payment_charge_id: "ch_10" } } };
  assertEquals(await handlePaymentUpdate(upd, store.payment()), "paid_delivered");
  assertEquals(await handlePaymentUpdate(upd, store.payment()), "duplicate");
  assertEquals(store.delivered.length, 2); // 2 médias, livrés une seule fois
  assertEquals(store.paidHooks, 1);
  // Même chose pour un média payant acheté (pas d'identifiant de paiement : la commande sert de verrou).
  const o2 = store.openOrder(OFFER, "o_test_payload_11") as StarOrder;
  const pm = { update_id: 78, purchased_paid_media: { from: { id: 5 }, paid_media_payload: o2.payload } };
  assertEquals(await handlePaymentUpdate(pm, store.payment()), "paid_by_telegram");
  assertEquals(await handlePaymentUpdate(pm, store.payment()), "duplicate");
  assertEquals(store.paidHooks, 2);
  // Et une seule offre ouverte par contact et par offre : pas de double commande.
  const store3 = fakeStore(); const tg3 = fakeTelegram(); const m = mock(store3, tg3);
  await runTurn(m, state({ batch: [contact("c'est combien ?")] }));
  const m2 = mock(store3, tg3);
  const r2 = await runTurn(m2, state({ batch: [contact("c'est combien déjà ?")] }));
  assertEquals(tg3.calls.filter((c) => c.method === "sendPaidMedia").length, 1);
  assertEquals(store3.orders.size, 1);
  assert(m2.sent[0] && /au-dessus/.test(m2.sent[0]), "renvoie vers l'offre déjà affichée");
  assertEquals(r2.outcome, "sent");
});

Deno.test("statuts : un refus commercial n'est pas un blocage total, un achat fait passer client", () => {
  assertEquals(nextStatus("OFFER_SENT", "offer_declined"), "OFFER_DECLINED");
  assertEquals(nextStatus("OFFER_DECLINED", "commercial_optout"), "COMMERCIAL_OPTOUT");
  assertEquals(nextStatus("COMMERCIAL_OPTOUT", "optin"), "INTERESTED");
  assertEquals(nextStatus("DO_NOT_CONTACT", "optin"), null);
  assertEquals(nextStatus("INTERESTED", "purchase"), "CUSTOMER");
  assertEquals(nextStatus("COMMERCIAL_OPTOUT", "offer_sent"), null);
});

Deno.test("Stars : un contenu marqué adulte n'est jamais mis en vente en Stars", async () => {
  const store = fakeStore(); const tgSim = fakeTelegram(); const m = mock(store, tgSim);
  const r = await runTurn(m, state({ starOffers: [{ ...OFFER, adult_only: true }], batch: [contact("c'est combien ?")] }));
  assertEquals(tgSim.calls.length, 0);
  assert(!r.plan.starsOffer);
});

// ================= Mode test, « ne me contacte plus » et réconciliation =================

Deno.test("DNC : même une demande de prix explicite ne déclenche ni offre ni lien, la réponse reste brève", async () => {
  const store = fakeStore(); store.chat = { status: "DO_NOT_CONTACT", optout: true, dnc: true };
  const tgSim = fakeTelegram(); const m = mock(store, tgSim);
  const r = await runTurn(m, state({ commercial: fromStore(store), batch: [contact("c'est combien ton pack ? je veux acheter")] }));
  assertEquals(m.presented, 0);
  assertEquals(tgSim.calls.length, 0); // ni sendPaidMedia ni createInvoiceLink
  assert(r.plan.statusEvent !== "optin", "le refus de contact reste en mémoire");
  assert(r.plan.guidance.some((g) => /ne plus être contactée/.test(g)));
  assertEquals(store.chat.dnc, true);
});

Deno.test("mode test : offres Stars actives seulement pour le contact de test tant que la vente est désactivée", async () => {
  assertEquals(starsActiveFor(false, false), false);
  assertEquals(starsActiveFor(false, true), true);
  assertEquals(starsActiveFor(true, false), true);
  // Client ordinaire, vente désactivée : aucune offre Stars, même sur demande.
  const s1 = fakeStore(); const t1 = fakeTelegram(); const m1 = mock(s1, t1);
  await runTurn(m1, state({ starsEnabled: starsActiveFor(false, false), batch: [contact("c'est combien ton pack ?")] }));
  assertEquals(m1.presented, 0);
  assert(!t1.calls.some((c) => c.method === "sendPaidMedia" || c.method === "createInvoiceLink"));
  // Contact de test : l'offre est présentée (simulée, aucun appel réseau).
  const s2 = fakeStore(); const t2 = fakeTelegram(); const m2 = mock(s2, t2);
  await runTurn(m2, state({ starsEnabled: starsActiveFor(false, true), batch: [contact("c'est combien ton pack ?")] }));
  assertEquals(m2.presented, 1);
  assert(t2.calls.some((c) => c.method === "sendPaidMedia"));
});

Deno.test("réconciliation : seul un paiement officiel du bot avec notre payload confirme une commande", () => {
  const orders: ReconOrder[] = [
    { id: "o1", payload: "p1", status: "offered", delivery: "paid_media", star_count: 1 },
    { id: "o2", payload: "p2", status: "offered", delivery: "invoice_link", star_count: 1 },
    { id: "o3", payload: "p3", status: "delivered", delivery: "invoice_link", star_count: 1 },
    { id: "o4", payload: "p4", status: "offered", delivery: "invoice_link", star_count: 5 },
  ];
  const r = matchStarTransactions([
    { id: "t1", amount: 1, date: 1, source: { type: "user", transaction_type: "paid_media_payment", paid_media_payload: "p1", user: { id: 555 } } },
    { id: "t2", amount: 1, date: 2, source: { type: "user", transaction_type: "invoice_payment", invoice_payload: "p2", user: { id: 555 } } },
    { id: "t3", amount: 1, date: 3, source: { type: "user", transaction_type: "invoice_payment", invoice_payload: "p3" } },
    { id: "t4", amount: 1, date: 4, source: { type: "user", transaction_type: "invoice_payment", invoice_payload: "p4" } }, // montant faux
    { id: "t5", amount: 1, date: 5, source: { type: "user", transaction_type: "invoice_payment", invoice_payload: "inconnu" } },
    { id: "t6", amount: 1, date: 6, source: { type: "fragment" } },
  ], orders);
  const by = Object.fromEntries(r.map((x) => [x.order.id, x]));
  assertEquals(Object.keys(by).sort(), ["o1", "o2", "o3", "o4"]); // ni payload inconnu, ni transaction non-utilisateur
  assertEquals([by.o1.confirm, by.o1.charge, by.o1.payer], [true, "paid_media:o1", 555]);
  assertEquals([by.o2.confirm, by.o2.charge], [true, "t2"]);
  assertEquals(by.o3.confirm, false); // déjà livrée : pas de seconde livraison
  assertEquals(by.o4.confirm, false);
  assert(by.o4.problem?.includes("montant"));
});

Deno.test("diagnostic : seuls les noms de champs sont conservés, jamais le contenu", () => {
  assertEquals(paymentDiagnostic({ update_id: 1, business_message: { text: "salut", chat: { id: 1 } } }), null);
  const d = paymentDiagnostic({ update_id: 2, business_message: { paid_star_count: 1, text: "secret", successful_payment: { invoice_payload: "p" } } })!;
  assertEquals(d.payment_fields.sort(), ["paid_star_count", "successful_payment"]);
  assertEquals(d.business, true);
  assert(!JSON.stringify(d).includes("secret") && !JSON.stringify(d).includes("\"p\""));
  assertEquals(paymentDiagnostic({ update_id: 3, nouveau_type: {} })!.update_keys, ["update_id", "nouveau_type"]);
});

// ================= Envoi manuel d'une offre au compte de test =================
const TEST_ID = 7000001, CLIENT_ID = 8123456;
const okInput = { isAdmin: true, allowedTgId: TEST_ID, chat: { tg_chat_id: TEST_ID, do_not_contact: false }, offer: OFFER, hasConnection: true };

Deno.test("envoi de test : seul un administrateur, vers le seul identifiant Telegram autorisé", () => {
  assertEquals(manualTestSendRefusal(okInput), null);
  assert(manualTestSendRefusal({ ...okInput, isAdmin: false })!.includes("administrateurs"));
  assert(manualTestSendRefusal({ ...okInput, allowedTgId: null })!.includes("Aucun identifiant"));
  // Un vrai client n'est jamais contacté, même par un administrateur.
  assert(manualTestSendRefusal({ ...okInput, chat: { tg_chat_id: CLIENT_ID, do_not_contact: false } })!.includes("pas le compte de test"));
  assert(manualTestSendRefusal({ ...okInput, chat: { tg_chat_id: TEST_ID, do_not_contact: true } })!.includes("ne plus être contacté"));
  assert(manualTestSendRefusal({ ...okInput, hasConnection: false })!.includes("Business"));
  assert(manualTestSendRefusal({ ...okInput, offer: { ...OFFER, adult_only: true } }) !== null);
  assert(manualTestSendRefusal({ ...okInput, offer: { ...OFFER, active: false } }) !== null);
  assert(manualTestSendRefusal({ ...okInput, offer: null }) !== null);
});

Deno.test("envoi de test : sendPaidMedia via la connexion Business, photo floutée, aucun double envoi", async () => {
  const store = fakeStore(); const tgSim = fakeTelegram();
  const deps = {
    connectionId: "bc1", tgChatId: TEST_ID, tg: tgSim.tg,
    async mediaUrl(ref: string) { return `https://signed.example/${ref}`; },
    async openOrder(o: StarOffer, p: string) { return store.openOrder(o, p); },
    async setOrderMessage() {}, async cancelOrder(id: string) { store.orders.get(id)!.status = "cancelled"; },
  };
  const first = await presentStarsOffer(deps, OFFER, null);
  assert(first.ok);
  const call = tgSim.calls[0];
  assertEquals([call.method, call.body.business_connection_id, call.body.chat_id, call.body.star_count], ["sendPaidMedia", "bc1", TEST_ID, 250]);
  assertEquals(call.body.protect_content, true);
  // Deuxième clic (ou double clic simultané) : la commande ouverte bloque tout nouvel envoi.
  const second = await presentStarsOffer(deps, OFFER, null);
  assertEquals(second.ok, false);
  assertEquals(!second.ok && second.alreadyOpen, true);
  assertEquals(tgSim.calls.filter((c) => c.method === "sendPaidMedia").length, 1);
  // Rien n'est livré avant l'événement officiel Telegram.
  assertEquals(store.delivered.length, 0);
  assertEquals([...store.orders.values()][0].status, "offered");
});

Deno.test("envoi de test → paiement officiel : déblocage par Telegram, commande payée une seule fois", async () => {
  const store = fakeStore();
  const o = store.openOrder(OFFER, "p_test") as StarOrder;
  const upd = { update_id: 1, purchased_paid_media: { from: { id: TEST_ID }, paid_media_payload: "p_test" } };
  await handlePaymentUpdate(upd, store.payment());
  assertEquals(store.orders.get(o.id)!.status, "delivered"); // média payant : Telegram a débloqué la photo
  assertEquals(store.delivered.length, 0); // le bot n'envoie aucune copie supplémentaire
  assertEquals(store.paidHooks, 1);
  await handlePaymentUpdate({ ...upd, update_id: 2 }, store.payment()); // même achat signalé deux fois
  assertEquals(store.paidHooks, 1);
});

Deno.test("offres automatiques : restent coupées pour les clients, et le mode test exige l'identifiant autorisé", async () => {
  assertEquals(isAuthorizedTestChat(true, TEST_ID, TEST_ID), true);
  assertEquals(isAuthorizedTestChat(true, CLIENT_ID, TEST_ID), false); // un client marqué par erreur reste exclu
  assertEquals(isAuthorizedTestChat(true, TEST_ID, null), false);
  assertEquals(isAuthorizedTestChat(false, TEST_ID, TEST_ID), false);
  const s = fakeStore(); const t = fakeTelegram(); const m = mock(s, t);
  await runTurn(m, state({ starsEnabled: starsActiveFor(false, isAuthorizedTestChat(true, CLIENT_ID, TEST_ID)), batch: [contact("c'est combien ? je veux acheter")] }));
  assertEquals(m.presented, 0);
  assertEquals(t.calls.length, 0);
});
