// Exception « À examiner », plafonds par contact et évocation commerciale unique : décisions pures, sans réseau,
// sans Telegram, sans appel NoTrack.
// deno test functions/worker/budget_offer_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { budgetOfferEligibility, budgetOfferOperationId, budgetOfferRequest, type BudgetOfferChat, type BudgetOfferContext } from "./budget_offer.ts";
import { budgetDecision, budgetSuspensionLiftable, contactRankAllows, DEFAULT_PROFIT, type ProfitSettings, SOFT_OFFER_GUIDANCE, softOfferDue } from "./profit.ts";
import { decideTurn, type TurnState } from "./engine.ts";

const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", maxCalls: 15, maxUsd: 0.03, interestFactor: 2, softOfferEnabled: true, softOfferAfter: 6 };
const BUDGET: BudgetOfferChat = { ai_suspended: true, ai_suspended_source: "budget", ai_stopped: false, do_not_contact: false, commercial_optout: false, contact_status: "ACTIVE" };
const CTX: BudgetOfferContext = { baseMode: "auto", alreadySentThisSuspension: false, offerPresentedRecently: false, declined: false, underageSignal: false };

Deno.test("demande de prix tardive (« À examiner ») : une offre exacte possible, sans appel IA", () => {
  for (const t of ["c'est combien ?", "quel est le prix ?", "tu as des photos payantes ?", "tu vends un pack ?", "je veux acheter ta photo", "t'as des trucs privés ?"]) {
    assert(budgetOfferRequest(t), t);
  }
  assertEquals(budgetOfferEligibility(BUDGET, CTX).ok, true);
  assertEquals(budgetOfferEligibility({ ...BUDGET, contact_status: "INTERESTED" }, CTX).ok, true);
  assertEquals(budgetOfferEligibility({ ...BUDGET, contact_status: "OFFER_SENT" }, CTX).ok, true); // offre ancienne (> 24 h, avant la suspension)
});

Deno.test("pas de demande explicite, refus ou hésitation : jamais d'offre", () => {
  for (const t of ["salut ça va ?", "tu fais quoi ce soir ?", "je ne paierai jamais", "je paie pas", "c'est trop cher", "peut-être plus tard", "pas maintenant", "", "ta vie privée te regarde"]) {
    assertEquals(budgetOfferRequest(t), null, t);
  }
});

Deno.test("jamais pour « Pas payé », suspension manuelle, IA arrêtée, ne plus contacter ou refus des sollicitations", () => {
  const cases: [Partial<BudgetOfferChat>, string][] = [
    [{ ai_suspended_source: "auto_refusal", contact_status: "NOT_PAID" }, "pas une suspension pour budget"],
    [{ ai_suspended_source: "owner" }, "pas une suspension pour budget"],
    [{ ai_suspended: false, ai_suspended_source: null }, "pas une suspension pour budget"],
    [{ ai_stopped: true }, "IA arrêtée pour ce contact"],
    [{ do_not_contact: true }, "ne plus contacter"],
    [{ commercial_optout: true }, "refus des sollicitations"],
    [{ contact_status: "NOT_PAID" }, "statut NOT_PAID"],
    [{ contact_status: "OFFER_DECLINED" }, "statut OFFER_DECLINED"],
    [{ contact_status: "DO_NOT_CONTACT" }, "statut DO_NOT_CONTACT"],
  ];
  for (const [patch, reason] of cases) assertEquals(budgetOfferEligibility({ ...BUDGET, ...patch }, CTX), { ok: false, reason }, JSON.stringify(patch));
  assertEquals(budgetOfferEligibility(BUDGET, { ...CTX, declined: true }).ok, false);
  assertEquals(budgetOfferEligibility(BUDGET, { ...CTX, underageSignal: true }).ok, false);
  // Observation ou validation : aucun envoi automatique, le propriétaire est prévenu.
  assertEquals(budgetOfferEligibility(BUDGET, { ...CTX, baseMode: "validation" }).ok, false);
  assertEquals(budgetOfferEligibility(BUDGET, { ...CTX, baseMode: "observation" }).ok, false);
});

Deno.test("doublons : une seule offre par suspension, jamais si une offre équivalente vient d'être présentée", () => {
  assertEquals(budgetOfferEligibility(BUDGET, { ...CTX, alreadySentThisSuspension: true }).reason, "offre exacte déjà envoyée pendant cette suspension");
  assertEquals(budgetOfferEligibility(BUDGET, { ...CTX, offerPresentedRecently: true }).reason, "offre équivalente déjà présentée");
  // Clé unique (conversation_actions.operation_id) : deux exécutions simultanées de la même suspension → une seule réservation.
  const at = "2026-12-06T10:00:00.000Z";
  assertEquals(budgetOfferOperationId(42, at), budgetOfferOperationId(42, at));
  assert(budgetOfferOperationId(42, at) !== budgetOfferOperationId(42, "2026-12-08T10:00:00.000Z")); // nouvelle suspension
  assert(budgetOfferOperationId(42, at) !== budgetOfferOperationId(43, at));
  assert(budgetOfferOperationId(42, at).length <= 200);
});

Deno.test("plafonds : 15 appels, 30 si intérêt, 0,03 $ ; une suspension budget n'est pas un refus", () => {
  const d = (calls: number, usd: number, interest = false, confirmedPurchase = false) => budgetDecision(ON, { calls, usd, interest, confirmedPurchase });
  assertEquals(d(14, 0.008).verdict, "allow");
  assertEquals(d(15, 0.009).verdict, "suspend");
  assertEquals(d(29, 0.018, true).verdict, "allow");
  assertEquals(d(30, 0.018, true).verdict, "suspend");
  assertEquals([d(3, 0.03).verdict, d(3, 0.059, true).verdict, d(3, 0.06, true).verdict], ["suspend", "allow", "suspend"]);
  assertEquals(d(0, 0).limitCalls, 15);
  assertEquals(d(0, 0, true).limitCalls, 30);
  // Simulation : rien n'est suspendu, la décision est seulement journalisée.
  assertEquals(budgetDecision({ ...ON, mode: "simulate" }, { calls: 99, usd: 0.1, interest: false, confirmedPurchase: false }).verdict, "simulate");
  assert(!/refus|pas pay/i.test(d(15, 0.009).reason ?? ""));
});

Deno.test("achat confirmé : aucune limite, la suspension budget est levée (jamais « Pas payé » ni ne plus contacter)", () => {
  const paid = budgetDecision(ON, { calls: 500, usd: 1, interest: false, confirmedPurchase: true });
  assertEquals([paid.verdict, paid.enforce], ["allow", false]);
  assertEquals(budgetSuspensionLiftable("budget", true), true);
  assertEquals(budgetSuspensionLiftable("budget", false), false);
  assertEquals(budgetSuspensionLiftable("auto_refusal", true), false);
  assertEquals(budgetSuspensionLiftable("owner", true), false);
  assertEquals(budgetSuspensionLiftable("budget", true, true), false);
});

Deno.test("appels simultanés : à la limite, une seule réservation passe (rang réussis + réservations vivantes)", () => {
  // Deux tours concurrents à 14 appels réussis : réservations de rang 15 et 16.
  assertEquals([contactRankAllows(15, 15), contactRankAllows(16, 15)], [true, false]);
  assertEquals([contactRankAllows(30, 30), contactRankAllows(31, 30)], [true, false]);
  assertEquals(contactRankAllows(999, null), true); // acheteur : pas de plafond
  assert(budgetDecision(ON, { calls: 14, usd: 0.008, interest: false, confirmedPurchase: false }).enforce);
});

Deno.test("évocation commerciale : une seule fois après 6 messages, sans prix ni lien, fidèle au catalogue", () => {
  const base = { contactMessages: 6, offersPresented: 0, softOfferDone: false, status: "ACTIVE", optout: false, declined: false, underage: false, purchased: false, offersAvailable: true };
  assertEquals(softOfferDue(ON, base), true);
  assertEquals(softOfferDue(ON, { ...base, contactMessages: 5 }), false);
  for (const patch of [{ softOfferDone: true }, { offersPresented: 1 }, { optout: true }, { declined: true }, { underage: true }, { purchased: true }, { offersAvailable: false }, { status: "NOT_PAID" }, { status: "OFFER_DECLINED" }]) {
    assertEquals(softOfferDue(ON, { ...base, ...patch }), false, JSON.stringify(patch));
  }
  assertEquals(softOfferDue({ ...ON, softOfferEnabled: false }, base), false);
  assert(/Aucun prix, aucun lien/.test(SOFT_OFFER_GUIDANCE) && /catalogue actif/.test(SOFT_OFFER_GUIDANCE));
  // Moteur : l'évocation n'est ajoutée qu'à un tour ordinaire, jamais à une demande de prix (l'offre exacte part alors).
  const at = new Date().toISOString();
  const st = (text: string): TurnState => ({
    mode: "auto", batch: [{ role: "contact", text, at }], recent: [{ role: "contact", text: "salut", at }, { role: "ai", text: "Coucou !", at }, { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 2, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null, softOffer: true,
  });
  assert(decideTurn(st("tu fais quoi ce week-end ?")).softOffer);
  const price = decideTurn(st("c'est combien ?"));
  assertEquals([price.softOffer, price.wantsOffer], [false, true]);
  assertEquals(decideTurn(st("je ne paierai jamais")).softOffer, false);
});
