// Activation du budget par contact : réécritures soumises au plafond, offres exactes sur demande, refus sans appel IA.
// Dépendances simulées : aucun réseau, aucun message Telegram, aucun appel NoTrack.
// deno test functions/worker/profit_activation_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type Deps, decideTurn, runTurn, type TurnState } from "./engine.ts";
import { classifyNoPay } from "./nopay.ts";
import { budgetDecision, ContactBudgetReached, DEFAULT_PROFIT, type ProfitSettings } from "./profit.ts";
import { classifyIntent } from "./v4.ts";

const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", maxCalls: 15, maxUsd: 0.03, interestFactor: 2 };

type Calls = { sent: string[]; caps: (number | null)[]; budget: string[]; suspended: string[] };
function deps(replies: (string | Error)[]): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], caps: [], budget: [], suspended: [] };
  let i = 0;
  const d: Deps = {
    replyId: 1,
    async llm(_g, o) {
      calls.caps.push(o?.contactCap ?? null);
      const r = replies[i++] ?? null;
      if (r instanceof Error) throw r;
      return r;
    },
    async offer() { return { text: "• Mon selfie — 5€\nhttps://exemple.test/p", linkIds: [2] }; },
    async sendText(t) { calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { return { message_id: 200 }; },
    async reserve() { return true; }, async log() {}, async newContactMessagesSince() { return 0; },
    async handoff() {}, async markDeclined() {}, async sleep() {}, async track() {},
    async recordRefusal() { return { cancelled: 0 }; }, async setStatus() {},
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
const atLimit = () => budgetDecision(ON, { calls: 14, usd: 0.008, confirmedPurchase: false, interest: false });

Deno.test("réécriture après blocage : même plafond que le premier appel (le budget ne peut pas être contourné)", async () => {
  // Première réponse : fausse annonce de photo, bloquée ; la réécriture passe par le même plafond.
  const { d, calls } = deps(["Je t'envoie une photo tout de suite 😘", "Haha je vois, et toi ta soirée ?"]);
  await runTurn(d, state("tu fais quoi ce soir ?", { budget: atLimit() }));
  assertEquals(calls.caps, [15, 15]);
  assertEquals(calls.sent, ["Haha je vois, et toi ta soirée ?"]);
});

Deno.test("réécriture refusée par le plafond : aucun appel de plus, aucune erreur, pas de suspension au milieu d'une réponse", async () => {
  const full = new ContactBudgetReached("Budget IA par contact atteint : 15 appels IA sans achat (limite 15)");
  const { d, calls } = deps(["Je t'envoie une photo tout de suite 😘", full]);
  const r = await runTurn(d, state("tu fais quoi ce soir ?", { budget: atLimit() }));
  assertEquals(calls.caps.length, 2);
  assertEquals(calls.budget, []); // « À examiner » au tour suivant, par la décision de budget avant l'appel
  assert(!calls.sent.some((t) => /photo/i.test(t)), JSON.stringify(calls.sent));
  assert(["nothing", "sent"].includes(r.outcome));
  // Même chose pour la réécriture anti-répétition (elle aurait levé l'erreur jusqu'au worker).
  const recentAi = "Haha je vois, et toi ta soirée ?";
  const at = new Date().toISOString();
  const { d: d2, calls: c2 } = deps([recentAi, full]);
  const r2 = await runTurn(d2, state("mdr", { budget: atLimit(), recent: [{ role: "ai", text: recentAi, at }, { role: "contact", text: "mdr", at }] }));
  assertEquals(c2.caps, [15, 15]);
  assertEquals(c2.budget, []);
  assert(["nothing", "sent"].includes(r2.outcome));
});

Deno.test("demande de prix, de photo payante, de pack ou de contenu privé : l'offre exacte du catalogue, sans appel IA", async () => {
  for (const t of ["c'est combien ?", "tu as des photos payantes ?", "tu vends un pack ?", "tu as un pack ?", "t'as des trucs privés ?",
    "je peux voir ton contenu privé ?", "tu as du contenu exclusif ?", "comment je peux payer ?"]) {
    assert(decideTurn(state(t)).wantsOffer, t);
    const { d, calls } = deps([]);
    await runTurn(d, state(t, { budget: budgetDecision(ON, { calls: 40, usd: 0.05, confirmedPurchase: false, interest: true }) }));
    assertEquals([calls.caps.length, calls.sent.length, calls.budget.length], [0, 1, 0], t);
  }
  // Conversation ordinaire : pas d'offre imposée.
  for (const t of ["tu fais quoi ce soir ?", "ta vie privée te regarde 😄", "il y a des offres d'emploi à Paris ?", "je veux voir plus de toi"]) {
    assertEquals(classifyIntent(t).intent === "exclusive_question" || classifyIntent(t).intent === "price_question", false, t);
  }
});

Deno.test("refus explicite détecté sans appel IA ; hésitation et question de prix ne sont jamais des refus", async () => {
  for (const t of ["je ne paierai jamais", "je ne paie jamais pour ça", "je paie pas", "je veux rien acheter", "je n'achète rien, je viens juste discuter"]) {
    assert(classifyNoPay(t, { offerPending: false }).suspend, t);
    const { d, calls } = deps(["ne doit pas être appelé"]);
    await runTurn(d, state(t));
    assertEquals([calls.caps.length, calls.sent.length, calls.suspended.length], [0, 0, 1], t);
  }
  for (const t of ["c'est trop cher", "peut-être plus tard", "pas maintenant", "j'ai pas d'argent ce mois-ci", "c'est combien déjà ?", "je paierai demain"]) {
    assertEquals(classifyNoPay(t, { offerPending: true }).suspend, false, t);
  }
});
