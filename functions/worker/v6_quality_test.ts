// V6 — défauts observés en production le 7 déc. 2026 (conversations anonymisées), rejoués sans réseau :
// aucun message Telegram, aucun appel NoTrack, aucun paiement réel (Stars simulées).
// deno test functions/worker/v6_quality_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { acceptsProposal, decideTurn, type Deps, proposesPhoto, runTurn, type TurnState } from "./engine.ts";
import { stripPaidTease, validateClaims } from "./actions.ts";
import { handlePaymentUpdate, type PaymentDeps, type StarOrder, starsTextsFor } from "./stars.ts";

type Calls = { sent: string[]; media: number; llm: number; tracks: string[] };
function deps(llmTexts: string[] = ["Ah oui, raconte-moi."]): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], media: 0, llm: 0, tracks: [] };
  const d: Deps = {
    replyId: 1,
    async llm() { return llmTexts[Math.min(calls.llm++, llmTexts.length - 1)]; },
    async offer() { return null; },
    async sendText(t) { calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { calls.media++; return { message_id: 200 }; },
    async reserve() { return true; },
    async log() {},
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(kind, detail) {
      const dd = detail as any;
      calls.tracks.push(kind === "quality_fix" ? `${kind}:${(dd.issues ?? []).join(",")}` : kind === "claim_blocked" ? `${kind}:${(dd.violations ?? []).join(",")}` : kind);
    },
    async sleep() {},
    async recordRefusal() { return { cancelled: 0 }; },
    async setStatus() {},
    async suspendAI() { return { cancelled: 0 }; },
    async suspendBudget() { return { cancelled: 0 }; },
  };
  return { d, calls };
}

const FREE = { id: 1, ref: "u/free1.jpg", kind: "photo" as const, tier: "free" as const, caption: null, link_id: null, active: true, description: null };
/** Lot de messages du contact reçu après l'historique ([rôle, texte], du plus ancien au plus récent). */
function state(batch: string[], history: [string, string][], extra: Partial<TurnState> = {}): TurnState {
  const at = new Date().toISOString();
  const b = batch.map((text) => ({ role: "contact" as const, text, at }));
  return {
    mode: "auto", batch: b,
    recent: [...history.map(([role, t]) => ({ role: role as any, text: t, at })), ...b],
    freeMediaEnabled: true, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 1, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null, ...extra,
  };
}

// Conversation réelle (anonymisée) : refus d'offre plus tôt, une photo gratuite déjà partie aujourd'hui.
const TEASE = "Ça me plaît bien, c'est clair et net 😊 Du coup, tu es curieux de voir la suite ? J'ai d'autres photos plus… détaillées";
const HISTORY: [string, string][] = [["contact", "Je peux avoir une belle photo de toi"], ["ai", "[Photo envoyée]"], ["contact", "Oui très direct je vais droit au but"], ["ai", TEASE]];
const DECLINED = { declined: true, commercial: { status: "OFFER_DECLINED" as const, optout: false, doNotContact: false, declinedOfferIds: [1] } };

// ---------- Compréhension : « oui / vas-y envoie » après une proposition de photo ----------
Deno.test("proposition de photo d'Elyna : détectée (question ou invitation), jamais sur un simple marqueur d'envoi", () => {
  assert(proposesPhoto(TEASE));
  assert(proposesPhoto("Au fait, j'ai aussi des photos exclusives si t'es curieux"));
  assert(proposesPhoto("Tu veux que je t'envoie un petit aperçu ?"));
  assert(!proposesPhoto("[Photo envoyée]"));
  assert(!proposesPhoto("Tu fais quoi ce soir ?"));
  assert(!proposesPhoto("J'adore les photos de voyage."), "pas de question ni d'invitation");
  assert(!proposesPhoto("Tu as vu ma photo ? Tu fais du foot ?"), "question sans proposition");
  assert(!proposesPhoto("Elle te plaît cette photo ? J'aime bien regarder les matchs, tu joues à quel poste ?"), "question sans proposition");
});

Deno.test("acceptation courte reconnue ; refus, report et longs messages exclus", () => {
  for (const ok of [["Ha oui sans aucun problème", "Vas y envoie"], ["oui"], ["Vas-y"], ["envoie la"], ["Carrément 😍"], ["je veux bien"], ["ok montre"]]) assert(acceptsProposal(ok), ok.join(" | "));
  for (const no of [["non merci"], ["pas maintenant"], ["oui mais pas maintenant"], ["nan"], ["plus tard peut-être"], ["bof"], ["Tu fais quoi dans la vie ? Moi je travaille dans le bâtiment depuis dix ans et j'adore ça"]]) assert(!acceptsProposal(no), no.join(" | "));
});

Deno.test("rejoué (contact ayant refusé une offre) : « vas-y envoie » → réponse honnête sans appel IA, ni faux envoi ni offre", async () => {
  const s = state(["Ha oui sans aucun problème", "Vas y envoie"], HISTORY, DECLINED);
  const plan = decideTurn(s);
  assertEquals(plan.context, "media_request");
  assert(plan.fixedText, "réponse déterministe");
  assert(!plan.actions.some((a) => a.type === "SEND_FREE_PHOTO"), "jamais de preview après un refus d'offre");
  assert(!plan.wantsOffer && !plan.starsOffer, "un « oui » vague n'est pas une intention d'achat");
  const { d, calls } = deps(["Voici la suite 😊"]);
  const r = await runTurn(d, s);
  assertEquals(calls.llm, 0);
  assertEquals(calls.media, 0);
  assert(!/voici|voilà|attends/iu.test(calls.sent.join(" ")), calls.sent.join(" | "));
  assertEquals(r.outcome, "sent");
});

Deno.test("acceptation d'une proposition, contact sans refus : la preview gratuite part (règles et quota inchangés)", () => {
  const s = state(["oui"], [["contact", "salut"], ["ai", "Tu veux que je t'envoie un petit aperçu ?"]], { catalog: [FREE] });
  const plan = decideTurn(s);
  assert(plan.actions.some((a) => a.type === "SEND_FREE_PHOTO"));
  // Quota du jour déjà utilisé : aucune nouvelle photo, réponse fixe.
  const used = state(["oui"], [["contact", "salut"], ["ai", "Tu veux que je t'envoie un petit aperçu ?"]], {
    catalog: [FREE, { ...FREE, id: 2, ref: "u/free2.jpg" }], deliveries: [{ media_ref: "u/free1.jpg", action: "SEND_FREE_PHOTO", status: "sent", at: new Date().toISOString() }],
  });
  const p2 = decideTurn(used);
  assert(!p2.actions.some((a) => a.type === "SEND_FREE_PHOTO"));
  assert(p2.fixedText);
});

Deno.test("sans proposition de photo, « oui » reste une réponse ordinaire (aucun envoi)", () => {
  const plan = decideTurn(state(["oui"], [["contact", "salut"], ["ai", "Tu aimes la montagne ?"]], { catalog: [FREE] }));
  assert(!plan.actions.some((a) => a.type === "SEND_FREE_PHOTO"));
  assert(plan.context !== "media_request");
});

// ---------- Faux envoi : « Voici la suite » après qu'Elyna a parlé de photos ----------
Deno.test("rejoué : « Voici la suite 😊 » après « j'ai d'autres photos » est bloqué (aucune photo jointe)", async () => {
  // Message du contact non reconnu comme acceptation : le modèle écrit, le contrôle d'affirmations doit bloquer.
  const s = state(["haha t'es marrante toi"], [["contact", "Oui très direct"], ["ai", "J'ai d'autres photos plus… détaillées, tu sais."]]);
  const { d, calls } = deps(["Voici la suite 😊", "Haha merci, tu es sympa."]);
  await runTurn(d, s);
  assert(calls.tracks.some((t) => t.startsWith("claim_blocked") && t.includes("photo_sent")), calls.tracks.join(" "));
  assert(!calls.sent.some((t) => /voici la suite/iu.test(t)), calls.sent.join(" | "));
});

Deno.test("rejoué : promesse retirée → « Attends-moi une seconde. » n'est plus envoyé seul", () => {
  const ctx = { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false, photoContext: true };
  const v = validateClaims("Tu es patient, ça me plaît 😊 Je te prépare un petit aperçu exclusif. Attends-moi une seconde.", ctx);
  assert(v.violations.includes("photo_promise"));
  assert(!/attends|seconde/iu.test(v.text), v.text);
  // Sans annonce de média bloquée, « attends » reste une phrase normale.
  assertEquals(validateClaims("Attends, tu habites où déjà ?", { ...ctx, photoContext: false }).text, "Attends, tu habites où déjà ?");
});

// ---------- Contenus payants relancés par le modèle après un refus ----------
Deno.test("relance de contenus payants retirée de la réponse du modèle, le reste est gardé", () => {
  const r = stripPaidTease(TEASE);
  assertEquals(r.text, "Ça me plaît bien, c'est clair et net 😊");
  assertEquals(r.removed, 2);
  assertEquals(stripPaidTease("Moi je suis à Paris, et toi ?").removed, 0);
  assertEquals(stripPaidTease("J'adore les photos de voyage.").removed, 0);
  assertEquals(stripPaidTease("J'ai aussi du contenu exclusif si tu veux.").removed, 1);
});

Deno.test("contact ayant refusé : la relance de contenus payants est retirée avant envoi ; contact ordinaire : inchangé", async () => {
  const reply = "C'est rafraîchissant 😊 J'ai d'autres photos plus intimes, tu sais.";
  const a = deps([reply]);
  await runTurn(a.d, state(["Oui je suis très direct"], [["contact", "salut"], ["ai", "Tu es du genre direct ?"]], DECLINED));
  assertEquals(a.calls.sent, ["C'est rafraîchissant 😊"]);
  assert(a.calls.tracks.includes("quality_fix:paid_tease_stripped"));
  const b = deps([reply]);
  await runTurn(b.d, state(["Oui je suis très direct"], [["contact", "salut"], ["ai", "Tu es du genre direct ?"]]));
  assert(!b.calls.tracks.includes("quality_fix:paid_tease_stripped"));
});

// ---------- Telegram Stars : alerte du propriétaire si la livraison échoue après paiement ----------
function payDeps(failDelivery: boolean) {
  const order: StarOrder & { user_id: string; offer_active: boolean; media: { id: number; ref: string; kind: "photo" }[]; tg_chat_id: number; connection_id: string | null } = {
    id: "ord1", chat_id: 12, offer_id: 5, payload: "o_test", delivery: "invoice_link", star_count: 35, status: "offered",
    user_id: "u1", offer_active: true, media: [{ id: 3, ref: "u/paid3.jpg", kind: "photo" }], tg_chat_id: 99, connection_id: "bc1",
  };
  const log = { alerts: [] as string[], statuses: [] as string[], events: new Set<string>() };
  const d: PaymentDeps = {
    async findOrder(p) { return p === order.payload ? order : null; },
    async recordEvent(e) { const k = `${e.kind}:${e.charge_id}`; if (log.events.has(k)) return false; log.events.add(k); return true; },
    async markPaid() { if (order.status !== "offered") return false; order.status = "paid"; return true; },
    async markDelivered() { order.status = "delivered"; log.statuses.push("delivered"); },
    async markDeliveryFailed(_id, err) { order.status = "delivery_failed"; log.statuses.push(`failed:${err}`); },
    async markRefunded() { order.status = "refunded"; },
    async deliver() { if (failDelivery) throw new Error("Média indisponible dans le stockage"); },
    async answerPreCheckout() {},
    async onPaid() {},
    async onDeliveryFailed(_o, err) { log.alerts.push(err); },
  };
  return { d, order, log };
}
const paid = (n: number) => ({ update_id: n, message: { from: { id: 5 }, successful_payment: { currency: "XTR", total_amount: 35, invoice_payload: "o_test", telegram_payment_charge_id: "ch_35" } } });

Deno.test("Stars : livraison en échec après paiement → statut « échec », propriétaire prévenu une seule fois", async () => {
  const { d, order, log } = payDeps(true);
  assertEquals(await handlePaymentUpdate(paid(1), d), "paid_delivery_failed");
  assertEquals(order.status, "delivery_failed");
  assertEquals(log.alerts, ["Média indisponible dans le stockage"]);
  // Confirmation Telegram rejouée : doublon, aucune nouvelle alerte ni double paiement.
  assertEquals(await handlePaymentUpdate(paid(2), d), "duplicate");
  assertEquals(log.alerts.length, 1);
});

Deno.test("Stars : livraison réussie → aucune alerte ; une alerte en échec ne bloque pas l'enregistrement", async () => {
  const ok = payDeps(false);
  assertEquals(await handlePaymentUpdate(paid(1), ok.d), "paid_delivered");
  assertEquals(ok.log.alerts.length, 0);
  const bad = payDeps(true);
  bad.d.onDeliveryFailed = () => Promise.reject(new Error("Telegram indisponible"));
  assertEquals(await handlePaymentUpdate(paid(1), bad.d), "paid_delivery_failed");
  assertEquals(bad.order.status, "delivery_failed");
});

// ---------- /terms et /paysupport pendant le mode test ----------
Deno.test("/terms : textes du propriétaire pour la vente ouverte, ou pour le compte de test en mode test ; repli sinon", () => {
  const closed = { stars_enabled: false, stars_test_tg_user_id: 777, stars_terms_text: "CGV perso", stars_support_text: "Support perso" };
  assertEquals(starsTextsFor([closed], 777)?.stars_terms_text, "CGV perso");
  assertEquals(starsTextsFor([closed], 123), null);
  const open = { stars_enabled: true, stars_test_tg_user_id: null, stars_terms_text: "CGV ouvertes", stars_support_text: null };
  assertEquals(starsTextsFor([closed, open], 777)?.stars_terms_text, "CGV ouvertes");
  assertEquals(starsTextsFor([], 777), null);
});
