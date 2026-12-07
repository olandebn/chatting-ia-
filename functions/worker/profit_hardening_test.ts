// Rentabilité — durcissement : appels simultanés, intérêt réel vs statut, offre réelle, achat confirmé, suspensions préservées.
// Dépendances simulées : aucun réseau, aucun message Telegram, aucun appel NoTrack.
// deno test functions/worker/profit_hardening_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type Deps, runTurn, type TurnState } from "./engine.ts";
import {
  budgetDecision, budgetSuspensionLiftable, ContactBudgetReached, contactRankAllows, DEFAULT_PROFIT, type ProfitSettings, turnShowsInterest,
} from "./profit.ts";

type Calls = { sent: string[]; llm: number; caps: (number | null)[]; suspended: string[]; budget: string[]; offers: number; tracks: string[] };

function deps(opts: { offerText?: string | null; llmThrows?: Error } = {}): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], llm: 0, caps: [], suspended: [], budget: [], offers: 0, tracks: [] };
  const d: Deps = {
    replyId: 1,
    async llm(_g, o) {
      calls.caps.push(o?.contactCap ?? null);
      if (opts.llmThrows) throw opts.llmThrows;
      calls.llm++;
      return "Haha je vois, et toi ta journée ?";
    },
    async offer() { calls.offers++; return opts.offerText ? { text: opts.offerText, linkIds: [3] } : null; },
    async sendText(t) { calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { return { message_id: 200 }; },
    async reserve() { return true; },
    async log() {},
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(kind, detail) { calls.tracks.push(kind === "ai_call_avoided" ? `${kind}:${(detail as any).reason}` : kind); },
    async sleep() {},
    async recordRefusal() { return { cancelled: 0 }; },
    async setStatus() {},
    async suspendAI(s) { calls.suspended.push(s.kind); return { cancelled: 1 }; },
    async suspendBudget(reason) { calls.budget.push(reason); return { cancelled: 1 }; },
  };
  return { d, calls };
}

function state(text: string, extra: Partial<TurnState> = {}): TurnState {
  const at = new Date().toISOString();
  return {
    mode: "auto", batch: [{ role: "contact", text, at }],
    recent: [{ role: "contact", text: "salut", at }, { role: "ai", text: "Coucou !", at }, { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 2, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null, ...extra,
  };
}

// Réglages validés : 15 appels sans intérêt, ×2 (30) si intérêt réel, 0,03 $.
const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", maxCalls: 15, maxUsd: 0.03, interestFactor: 2 };
const SIM: ProfitSettings = { ...ON, mode: "simulate" };
const INTERESTED = { status: "INTERESTED" as const, optout: false, doNotContact: false, declinedOfferIds: [] as number[] };

Deno.test("seuils validés : 15 appels sans intérêt, 30 avec intérêt, 0,03 $ (×2 si intérêt), simulation par défaut", () => {
  assertEquals(budgetDecision(ON, { calls: 14, usd: 0.0085, confirmedPurchase: false, interest: false }).verdict, "allow");
  assertEquals(budgetDecision(ON, { calls: 15, usd: 0.0091, confirmedPurchase: false, interest: false }).verdict, "suspend");
  assertEquals(budgetDecision(ON, { calls: 29, usd: 0.018, confirmedPurchase: false, interest: true }).verdict, "allow");
  const at30 = budgetDecision(ON, { calls: 30, usd: 0.018, confirmedPurchase: false, interest: true });
  assertEquals([at30.verdict, at30.limitCalls, at30.limitUsd], ["suspend", 30, 0.06]);
  assertEquals(budgetDecision(ON, { calls: 3, usd: 0.03, confirmedPurchase: false, interest: false }).verdict, "suspend"); // filet en $
  assertEquals(budgetDecision(SIM, { calls: 99, usd: 1, confirmedPurchase: false, interest: false }).verdict, "simulate");
  assertEquals(DEFAULT_PROFIT.mode, "off"); // sans colonne en base : rien ; la migration pose « simulate » par défaut
});

Deno.test("statut « Intéressé » sans intérêt dans ce message : la limite élargie (30) s'applique, elle n'est pas supprimée", async () => {
  const over30 = budgetDecision(ON, { calls: 30, usd: 0.018, confirmedPurchase: false, interest: true });
  const { d, calls } = deps();
  const r = await runTurn(d, state("mdr ouais grave, et toi ta journée", { commercial: INTERESTED, budget: over30 }));
  assertEquals(r.outcome, "sent"); // clôture fixe uniquement
  assertEquals(calls.budget.length, 1);
  assertEquals([calls.llm, calls.sent.length, calls.suspended.length], [0, 1, 0]); // « À examiner », jamais « Pas payé »
  // Le même contact qui exprime un intérêt réel dans ce message : l'offre réelle part, sans appel IA.
  const { d: d2, calls: c2 } = deps({ offerText: "• Pack photos — 9 €\nhttps://exemple.test/p" });
  await runTurn(d2, state("ok je veux acheter le pack", { commercial: INTERESTED, budget: over30 }));
  assertEquals([c2.budget.length, c2.llm], [0, 0]);
  assert(c2.sent.length === 1);
  // Aucune offre possible (délai de 24 h, catalogue vide) : la limite « intérêt exprimé » (30) tient, plus d'appel illimité.
  const { d: d4, calls: c4 } = deps();
  await runTurn(d4, state("ok je veux bien prendre le pack", { commercial: INTERESTED, budget: over30 }));
  assertEquals([c4.budget.length, c4.llm, c4.sent.length], [1, 0, 0]);
  const under = budgetDecision(ON, { calls: 25, usd: 0.015, confirmedPurchase: false, interest: true });
  const { d: d5, calls: c5 } = deps();
  await runTurn(d5, state("ok je veux bien prendre le pack", { commercial: INTERESTED, budget: under }));
  assertEquals([c5.caps, c5.sent.length], [[30], 1]);
  assert(turnShowsInterest("c'est combien ?", "price_question", false));
  assert(!turnShowsInterest("mdr ouais grave", "smalltalk", false));
  assert(!turnShowsInterest("je paie pas", "smalltalk", true)); // un refus n'est jamais un intérêt
});

Deno.test("appels simultanés : le plafond est re-vérifié à la réservation, un seul tour passe à la limite", async () => {
  // Rangs uniques (id croissant) : deux réservations à 14 appels réussis → rangs 15 et 16 ; seule la première passe.
  assert(contactRankAllows(15, 15));
  assert(!contactRankAllows(16, 15));
  assert(contactRankAllows(999, null));
  // Le moteur transmet le plafond seulement en mode actif, sans achat, sans intérêt exprimé dans ce message.
  const atLimit = budgetDecision(ON, { calls: 14, usd: 0.0085, confirmedPurchase: false, interest: false });
  const { d, calls } = deps();
  await runTurn(d, state("mdr ouais, et toi ta journée", { budget: atLimit }));
  assertEquals(calls.caps, [15]);
  // Réservation refusée (l'autre tour a pris le dernier appel) : « À examiner », rien n'est envoyé, aucun appel facturé.
  const { d: d2, calls: c2 } = deps({ llmThrows: new ContactBudgetReached("Budget IA par contact atteint : 15 appels IA sans achat (limite 15)") });
  const r2 = await runTurn(d2, state("mdr ouais, et toi ta journée", { budget: atLimit }));
  assertEquals(r2.outcome, "sent"); // seule la clôture fixe part, aucun appel facturé
  assertEquals([c2.budget.length, c2.sent.length, c2.llm, c2.suspended.length], [1, 1, 0, 0]);
  // Simulation : jamais de plafond transmis, rien ne change pour le contact.
  const { d: d3, calls: c3 } = deps();
  await runTurn(d3, state("mdr ouais, et toi ta journée", { budget: budgetDecision(SIM, { calls: 14, usd: 0.0085, confirmedPurchase: false, interest: false }) }));
  assertEquals(c3.caps, [null]);
  assertEquals(c3.sent.length, 1);
});

Deno.test("intention d'achat claire : l'offre réelle du catalogue part telle quelle (prix compris), même budget épuisé", async () => {
  const over = budgetDecision(ON, { calls: 40, usd: 0.03, confirmedPurchase: false, interest: true });
  const catalogText = "• Pack photos — 9 €\nhttps://exemple.test/p";
  const { d, calls } = deps({ offerText: catalogText });
  await runTurn(d, state("je veux acheter tes photos, c'est combien ?", { budget: over }));
  assertEquals(calls.offers, 1);
  assertEquals(calls.sent, [catalogText]);
  assertEquals([calls.llm, calls.budget.length], [0, 0]);
  // Catalogue vide : aucune offre ni aucun prix inventé (le texte envoyé ne vient pas d'une offre).
  const { d: d2, calls: c2 } = deps({ offerText: null });
  await runTurn(d2, state("je veux acheter tes photos, c'est combien ?", { budget: over }));
  assertEquals(c2.offers, 1);
  assert(!c2.sent.some((t) => /\d+\s?(?:€|\$|eur|usd)/i.test(t)));
});

Deno.test("après un achat confirmé : aucune limite, la livraison et le support ne sont jamais bloqués", async () => {
  const paid = budgetDecision(ON, { calls: 500, usd: 1, confirmedPurchase: true, interest: false });
  assertEquals([paid.verdict, paid.enforce], ["allow", false]);
  const { d, calls } = deps();
  await runTurn(d, state("j'ai pas reçu les photos", { budget: paid, confirmedPayments: [{ id: "pay_1", link_id: 3, at: new Date().toISOString() }] }));
  assertEquals(calls.budget.length, 0);
  assertEquals(calls.caps.every((c) => c === null), true);
  // « À examiner » + achat confirmé : la suspension est levée (webhook). Jamais pour « Pas payé », manuel ou ne plus contacter.
  assert(budgetSuspensionLiftable("budget", true));
  assert(!budgetSuspensionLiftable("budget", false));
  assert(!budgetSuspensionLiftable("budget", true, true));
  assert(!budgetSuspensionLiftable("auto_refusal", true));
  assert(!budgetSuspensionLiftable("owner", true));
  assert(!budgetSuspensionLiftable(null, true));
});

Deno.test("suspensions préservées : un refus reste « Pas payé », ne plus contacter n'est jamais transformé en « À examiner »", async () => {
  const over = budgetDecision(ON, { calls: 15, usd: 0.009, confirmedPurchase: false, interest: false });
  const { d, calls } = deps();
  await runTurn(d, state("je paie pas", { budget: over }));
  assertEquals([calls.suspended.length, calls.budget.length, calls.sent.length], [1, 0, 0]);
  const { d: d2, calls: c2 } = deps();
  await runTurn(d2, state("mdr ouais, et toi ta journée", { budget: over, commercial: { status: "DO_NOT_CONTACT", optout: true, doNotContact: true, declinedOfferIds: [] } }));
  assertEquals(c2.offers, 0);
  assert(!c2.sent.some((t) => /exclusi|offre|pack|€/i.test(t)));
});
