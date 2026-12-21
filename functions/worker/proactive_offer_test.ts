// Offre Stars proposée d'elle-même, une fois (réglage du propriétaire) : décisions et envoi simulés, sans réseau ni NoTrack.
// deno test functions/worker/proactive_offer_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { decideTurn, type Deps, runTurn, type TurnState } from "./engine.ts";
import { DEFAULT_PROFIT, parseProfitSettings, proactiveOfferDue, type ProfitSettings } from "./profit.ts";
import type { StarOffer } from "./stars.ts";

const offer = (id: number, stars: number, n: number): StarOffer => ({
  id, title: `Offre ${id}`, description: "Photos exclusives", star_count: stars, delivery: "paid_media", active: true, adult_only: false,
  required_media: n, media: Array.from({ length: n }, (_, i) => ({ id: id * 10 + i, ref: `paid/${id}-${i}.jpg`, kind: "photo" as const })),
});
const OFFERS = [offer(6, 90, 3), offer(5, 35, 1)];
const at = new Date().toISOString();
const st = (text: string, extra: Partial<TurnState> = {}): TurnState => ({
  mode: "auto", batch: [{ role: "contact", text, at }], recent: [{ role: "contact", text: "salut", at }, { role: "ai", text: "Coucou !", at }, { role: "contact", text, at }],
  freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
  handoffOpen: false, maxEmojis: 2, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
  offerPending: false, lastOfferId: null, softOffer: true, proactiveOffer: true, starsEnabled: true, starOffers: OFFERS, ...extra,
});

Deno.test("réglage : désactivé par défaut, lu depuis bot_settings", () => {
  assertEquals(DEFAULT_PROFIT.proactiveOffer, false);
  assertEquals(parseProfitSettings({}).proactiveOffer, false);
  assertEquals(parseProfitSettings({ proactive_offer: true }).proactiveOffer, true);
});

Deno.test("dû une seule fois, au seuil de messages, jamais après un refus, un achat, un arrêt ou un indice de minorité", () => {
  const p: ProfitSettings = { ...DEFAULT_PROFIT, proactiveOffer: true, softOfferAfter: 6 };
  const c = { contactMessages: 6, offersPresented: 0, status: "ACTIVE", optout: false, declined: false, underage: false, purchased: false, starsAvailable: true };
  assertEquals(proactiveOfferDue(p, c), true);
  assertEquals(proactiveOfferDue(p, { ...c, status: "INTERESTED" }), true);
  assertEquals(proactiveOfferDue({ ...p, proactiveOffer: false }, c), false);
  assertEquals(proactiveOfferDue(p, { ...c, contactMessages: 5 }), false);
  for (const patch of [{ offersPresented: 1 }, { optout: true }, { declined: true }, { underage: true }, { purchased: true }, { starsAvailable: false },
    { status: "NOT_PAID" }, { status: "OFFER_DECLINED" }, { status: "OFFER_SENT" }, { status: "CUSTOMER" }, { status: "DO_NOT_CONTACT" }, { status: "COMMERCIAL_OPTOUT" }]) {
    assertEquals(proactiveOfferDue(p, { ...c, ...patch }), false, JSON.stringify(patch));
  }
});

Deno.test("discussion ordinaire : la réponse part normalement, puis l'offre la moins chère (elle remplace l'évocation)", () => {
  const plan = decideTurn(st("tu fais quoi ce week-end ?"));
  assertEquals(plan.proactiveStars?.id, 5);
  assertEquals([plan.softOffer, plan.starsOffer, plan.fixedText], [false, null, null]);
  // Offre déjà refusée : la suivante ; toutes refusées : rien.
  assertEquals(decideTurn(st("t'es drôle 😂", { commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [5] } })).proactiveStars?.id, 6);
  assertEquals(decideTurn(st("t'es drôle 😂", { commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [5, 6] } })).proactiveStars, null);
});

Deno.test("simple réaction (« mdr ») : phrase d'introduction fixe puis l'offre, sans appel IA", () => {
  const plan = decideTurn(st("mdr"));
  assertEquals(plan.proactiveStars?.id, 5);
  assert(plan.fixedText && /exclusi/i.test(plan.fixedText), String(plan.fixedText));
  assertEquals(plan.skip, null);
});

Deno.test("jamais : réglage absent, refus, offre en attente, arrêt, client, minorité, sensible, demande de photo, prix", () => {
  const none = (t: string, extra: Partial<TurnState> = {}) => assertEquals(decideTurn(st(t, extra)).proactiveStars, null, `${t} ${JSON.stringify(extra)}`);
  none("tu fais quoi ?", { proactiveOffer: false });
  none("tu fais quoi ?", { starsEnabled: false });
  none("tu fais quoi ?", { declined: true });
  none("tu fais quoi ?", { offerPending: true });
  none("tu fais quoi ?", { underageHistory: true });
  none("tu fais quoi ?", { confirmedPayments: [{ id: "p", link_id: null, at }] });
  none("tu fais quoi ?", { commercial: { status: "ACTIVE", optout: true, doNotContact: false, declinedOfferIds: [] } });
  none("tu fais quoi ?", { commercial: { status: "DO_NOT_CONTACT", optout: true, doNotContact: true, declinedOfferIds: [] } });
  none("j'ai 15 ans");
  none("j'ai envie de mourir");
  none("envoie moi une photo");
  none("je ne paierai jamais");
  none("arrête de m'écrire");
  const price = decideTurn(st("c'est combien ?"));
  assertEquals([price.proactiveStars, price.starsOffer?.id], [null, 5]); // la demande explicite garde son propre chemin
});

function fakeDeps(o: { newMessages?: number; presentOk?: boolean } = {}) {
  const log: { action: string; status: string; detail?: unknown }[] = [], sent: string[] = [], presented: number[] = [];
  const d: Deps = {
    replyId: 7, llm: async () => "Rien de spécial, je me repose 😊", offer: async () => null,
    sendText: async (t) => { sent.push(t); return { message_id: sent.length }; },
    sendMedia: async () => ({ message_id: 99 }), reserve: async () => true,
    log: async (e) => { log.push({ action: e.action, status: e.status, detail: e.detail }); },
    newContactMessagesSince: async () => o.newMessages ?? 0, handoff: async () => {}, markDeclined: async () => {},
    track: async () => {}, sleep: async () => {},
    presentStars: async (x) => { presented.push(x.id); return o.presentOk === false ? { ok: false, alreadyOpen: false, reason: "refus Telegram" } as any : { ok: true, messageId: 50, orderId: "o1", text: "offre" } as any; },
  };
  return { d, log, sent, presented };
}

Deno.test("envoi : réponse puis offre, journalisée comme proposée d'elle-même", async () => {
  const f = fakeDeps();
  const r = await runTurn(f.d, st("tu fais quoi ce week-end ?"));
  assertEquals([r.outcome, f.sent.length, f.presented, r.proactiveShown?.id], ["sent", 1, [5], 5]);
  assert(f.log.some((l) => l.action === "PRESENT_STARS_OFFER" && l.status === "executed" && (l.detail as any)?.proactive === true));
});

Deno.test("envoi : rien si le contact a réécrit entre-temps, en mode validation, ou si Telegram refuse", async () => {
  const late = fakeDeps({ newMessages: 1 });
  const r1 = await runTurn(late.d, st("tu fais quoi ?"));
  assertEquals([late.presented.length, r1.proactiveShown], [0, undefined]);
  const val = fakeDeps();
  const r2 = await runTurn(val.d, st("tu fais quoi ?", { mode: "validation" }));
  assertEquals([r2.outcome, val.presented.length], ["draft", 0]);
  const ko = fakeDeps({ presentOk: false });
  const r3 = await runTurn(ko.d, st("tu fais quoi ?"));
  assertEquals([r3.outcome, r3.proactiveShown], ["sent", undefined]);
  assert(ko.log.some((l) => l.action === "PRESENT_STARS_OFFER" && l.status === "failed"));
});

// ---------- Ventes Stars coupées : le lien Dropp est proposé à la place ----------
const LINKS = [{ title: "Photo exclusive", price_label: "5 €", description: null }] as any;

Deno.test("Stars coupé : le lien Dropp est proposé, aux mêmes conditions", () => {
  const plan = decideTurn(st("tu fais quoi ce week-end ?", { starsEnabled: false, offerLinks: LINKS }));
  assertEquals([plan.proactiveLink, plan.proactiveStars, plan.softOffer], [true, null, false]);
  const r = decideTurn(st("mdr", { starsEnabled: false, offerLinks: LINKS }));
  assertEquals(r.proactiveLink, true);
  assert(r.fixedText);
  // Aucun lien avec prix, refus, minorité, arrêt, offre en attente, réglage absent : rien.
  for (const extra of [{ offerLinks: [] }, { declined: true }, { underageHistory: true }, { offerPending: true }, { proactiveOffer: false },
    { commercial: { status: "ACTIVE", optout: true, doNotContact: false, declinedOfferIds: [] } }] as Partial<TurnState>[]) {
    assertEquals(decideTurn(st("tu fais quoi ?", { starsEnabled: false, offerLinks: LINKS, ...extra })).proactiveLink, false, JSON.stringify(extra));
  }
  for (const t of ["j'ai 15 ans", "envoie moi une photo", "je ne paierai jamais"]) {
    assertEquals(decideTurn(st(t, { starsEnabled: false, offerLinks: LINKS })).proactiveLink, false, t);
  }
});

Deno.test("Stars coupé : la réponse part, puis le lien (texte d'offre proposée d'elle-même), une seule fois", async () => {
  const f = fakeDeps();
  const asked: boolean[] = [];
  f.d.offer = async (_i, proactive) => { asked.push(!!proactive); return { text: "Au fait, si ça te tente, j'ai un contenu privé :\n\n• Photo exclusive — 5 €\nhttps://dropp.fans/x", linkIds: [3] }; };
  const r = await runTurn(f.d, st("tu fais quoi ce week-end ?", { starsEnabled: false, offerLinks: LINKS }));
  assertEquals([r.outcome, f.sent.length, asked, r.proactiveLinkShown, f.presented.length], ["sent", 2, [true], true, 0]);
  assert(/dropp\.fans/.test(f.sent[1]));
  assert(f.log.some((l) => l.action === "PRESENT_OFFER" && l.status === "executed" && (l.detail as any)?.proactive));
  // planOffer refuse (délai de 24 h, refus, catalogue) : rien de plus n'est envoyé.
  const g = fakeDeps();
  g.d.offer = async () => null;
  const r2 = await runTurn(g.d, st("tu fais quoi ?", { starsEnabled: false, offerLinks: LINKS }));
  assertEquals([g.sent.length, r2.proactiveLinkShown], [1, undefined]);
  // Le contact a réécrit entre-temps : pas de lien.
  const h = fakeDeps({ newMessages: 1 });
  const r3 = await runTurn(h.d, st("tu fais quoi ?", { starsEnabled: false, offerLinks: LINKS }));
  assertEquals(r3.proactiveLinkShown, undefined);
});
