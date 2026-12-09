// Clôture « À examiner » : un seul message fixe quand le budget IA d'un contact est atteint, puis silence.
// Dépendances simulées : aucun réseau, aucun message Telegram réel, aucun appel NoTrack. Textes anonymes.
// deno test functions/worker/budget_closing_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type ActionLog, type Deps, runTurn, type TurnState } from "./engine.ts";
import { alreadyClosing, BUDGET_CLOSINGS, budgetClosingEligibility, pickBudgetClosing } from "./budget_closing.ts";
import { budgetOfferRequest } from "./budget_offer.ts";
import { budgetDecision, ContactBudgetReached, DEFAULT_PROFIT, mentionsPaidContent, type ProfitSettings } from "./profit.ts";
import { abortError, TelegramSendError } from "./send_state.ts";

const T0 = Date.parse("2026-12-07T18:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", maxCalls: 15, maxUsd: 0.03, interestFactor: 2, engagedFactor: 3, softOfferEnabled: true };
const OVER = budgetDecision(ON, { calls: 15, usd: 0.02, confirmedPurchase: false, interest: false });
const OVER_INTEREST = budgetDecision(ON, { calls: 30, usd: 0.05, confirmedPurchase: false, interest: true });
// Promesse de retour ou de disponibilité future : interdite dans une clôture.
const RETURN_PROMISE = /(je reviens|reviens vers|à plus|a plus|à bientôt|à demain|plus tard|tout à l'heure|je repasse|on se reparle|on continue)/i;

type Mock = Deps & { sent: string[]; order: string[]; llmN: number; logs: ActionLog[]; tracks: string[]; budget: string[]; suspended: string[]; reserved: Set<string>; offers: number };
function mock(opts: { sendThrows?: unknown; llmThrows?: unknown } = {}): Mock {
  let mid = 100;
  const m: Mock = {
    replyId: 7, sent: [], order: [], llmN: 0, logs: [], tracks: [], budget: [], suspended: [], reserved: new Set(), offers: 0,
    async llm() { m.llmN++; if (opts.llmThrows) throw opts.llmThrows; return "Ah oui, raconte-moi."; },
    async offer() { m.offers++; return null; },
    async sendText(t) { if (opts.sendThrows) throw opts.sendThrows; m.sent.push(t); m.order.push("send"); return { message_id: ++mid }; },
    async sendMedia() { return { message_id: ++mid }; },
    async reserve(op) { if (m.reserved.has(op)) return false; m.reserved.add(op); return true; },
    async log(e) { m.logs.push(e); },
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(k, d) { m.tracks.push(k === "ai_call_avoided" ? `${k}:${(d as any).reason}` : k === "budget_closing_skipped" ? `${k}:${(d as any).reason}` : k); },
    async sleep() {},
    async recordRefusal() { return { cancelled: 0 }; },
    async setStatus() {},
    async suspendAI(r) { m.suspended.push(r.reason); return { cancelled: 0 }; },
    async suspendBudget(reason) { m.budget.push(reason); m.order.push("suspend"); return { cancelled: 0 }; },
  };
  return m;
}

function state(text: string, over: Partial<TurnState> = {}, lastAi = "Coucou toi, ça va ?"): TurnState {
  const batch = [{ role: "contact" as const, text, at: at(0) }];
  return {
    mode: "auto", batch, recent: [{ role: "contact", text: "salut", at: at(-120) }, { role: "ai", text: lastAi, at: at(-60) }, ...batch],
    freeMediaEnabled: true, catalog: [], deliveries: [], declined: false, now: T0, random: () => 0,
    underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
    commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] }, offerPending: false, lastOfferId: null,
    budget: OVER, ...over,
  };
}

Deno.test("contact suspendu : UNE clôture fixe avant la suspension, aucun appel NoTrack", async () => {
  const m = mock();
  const r = await runTurn(m, state("et toi tu fais quoi ce soir"));
  assertEquals(r.outcome, "sent");
  assertEquals(m.llmN, 0);
  assertEquals(m.sent.length, 1);
  assert(BUDGET_CLOSINGS.includes(m.sent[0]), m.sent[0]);
  assertEquals(m.order, ["send", "suspend"]); // envoyée avant : après la suspension, le contrôle d'envoi la bloquerait
  assertEquals(m.budget.length, 1);
  assertEquals(m.suspended, []); // jamais « Pas payé »
  assert(m.reserved.has("7:SEND_TEXT:budget_closing"));
  assert(m.tracks.includes("ai_call_avoided:budget_closing"));
  assert(m.tracks.includes("ai_call_avoided:budget_suspended"));
  assert(m.logs.some((l) => l.action === "SUSPEND_AI_BUDGET" && (l.detail as any)?.closing === "sent"));
});

Deno.test("plafond atteint à la réservation (tours simultanés) : même clôture unique, aucun appel facturé", async () => {
  const atLimit = budgetDecision(ON, { calls: 14, usd: 0.0085, confirmedPurchase: false, interest: false });
  const m = mock({ llmThrows: new ContactBudgetReached("Budget IA par contact atteint : 15 appels IA sans achat (limite 15)") });
  const r = await runTurn(m, state("mdr ouais, et toi ta journée", { budget: atLimit }));
  assertEquals(r.outcome, "sent");
  assertEquals([m.sent.length, m.budget.length], [1, 1]);
});

Deno.test("pas de boucle : reprise de la même réponse → aucun second envoi ; contact suspendu qui bavarde → aucune réponse", async () => {
  const m = mock();
  m.reserved.add("7:SEND_TEXT:budget_closing");
  const r = await runTurn(m, state("et toi tu fais quoi ce soir"));
  assertEquals(r.outcome, "skipped");
  assertEquals(m.sent, []);
  assertEquals(m.budget.length, 1); // la suspension a quand même lieu
  // Après la suspension, le webhook ne planifie une réponse que pour une demande explicite de tarif ou de produit.
  for (const t of ["ok", "tu es là ?", "pourquoi tu réponds plus", "et toi ta journée"]) assertEquals(budgetOfferRequest(t), null, t);
});

Deno.test("contact intéressé qui demande un prix : parcours commercial existant, pas de clôture", async () => {
  const m = mock();
  const r = await runTurn(m, state("c'est combien le pack ?", { budget: OVER_INTEREST, commercial: { status: "INTERESTED", optout: false, doNotContact: false, declinedOfferIds: [] } }));
  assertEquals(m.offers, 1); // l'offre exacte est tentée (catalogue vide ici)
  assertEquals(m.sent, []);
  assertEquals(m.llmN, 0);
  assertEquals(r.outcome, "skipped");
  assert(m.tracks.some((t) => t.startsWith("budget_closing_skipped:demande commerciale")), m.tracks.join(" "));
  const m2 = mock();
  await runTurn(m2, state("ok je veux bien prendre le pack", { budget: OVER_INTEREST }));
  assertEquals(m2.sent, []);
});

Deno.test("commande commencée (offre en cours) : pas de clôture, le propriétaire reprend", async () => {
  const m = mock();
  const r = await runTurn(m, state("et toi tu fais quoi ce soir", { offerPending: true, budget: budgetDecision(ON, { calls: 45, usd: 0.08, confirmedPurchase: false, interest: true, engaged: true }) }));
  assertEquals(m.sent, []);
  assertEquals(m.budget.length, 1);
  assertEquals(r.outcome, "skipped");
});

Deno.test("contact qui a refusé l'offre : clôture neutre, sans aucun contenu commercial", async () => {
  const m = mock();
  await runTurn(m, state("mdr ok, et toi ta journée", { declined: true, commercial: { status: "OFFER_DECLINED", optout: false, doNotContact: false, declinedOfferIds: [5] } }));
  assertEquals(m.sent.length, 1);
  assert(!mentionsPaidContent(m.sent[0]), m.sent[0]);
  assert(!/(€|prix|pack|offre|stars|acheter|payer|contenu)/i.test(m.sent[0]), m.sent[0]);
});

Deno.test("ne plus contacter : silence total, la suspension a lieu", async () => {
  const m = mock();
  await runTurn(m, state("et toi tu fais quoi", { commercial: { status: "DO_NOT_CONTACT", optout: true, doNotContact: true, declinedOfferIds: [] } }));
  assertEquals(m.sent, []);
  const e = budgetClosingEligibility({ mode: "auto", batchText: "ok", lastAi: null, handoffOpen: false, underageHistory: false, refusalScope: "all" });
  assertEquals(e.ok, false);
});

Deno.test("fin déjà dite, mode validation, humain attendu, indice de minorité : aucune clôture", async () => {
  const m = mock();
  await runTurn(m, state("et toi tu fais quoi ce soir", {}, "Bonne nuit à toi 😊"));
  assertEquals(m.sent, []);
  assertEquals(m.budget.length, 1);
  const base = { mode: "auto" as const, batchText: "et toi ?", lastAi: "Coucou", handoffOpen: false, underageHistory: false };
  assert(budgetClosingEligibility(base).ok);
  assertEquals(budgetClosingEligibility({ ...base, mode: "validation" }).ok, false);
  assertEquals(budgetClosingEligibility({ ...base, handoffOpen: true }).ok, false);
  assertEquals(budgetClosingEligibility({ ...base, underageHistory: true }).ok, false);
});

Deno.test("propriétaire intervenu ou échec Telegram : pas de nouvel essai, la suspension a lieu", async () => {
  const m = mock({ sendThrows: abortError("Le propriétaire a répondu pendant la génération") });
  const r = await runTurn(m, state("et toi tu fais quoi ce soir"));
  assertEquals([r.outcome, m.sent.length, m.budget.length], ["skipped", 0, 1]);
  const m2 = mock({ sendThrows: new TelegramSendError("Bad Request: chat not found", true) });
  const r2 = await runTurn(m2, state("et toi tu fais quoi ce soir"));
  assertEquals([r2.outcome, m2.sent.length, m2.budget.length], ["skipped", 0, 1]);
  assert(m2.logs.some((l) => l.operation_id === "7:SEND_TEXT:budget_closing" && l.status === "failed"));
});

Deno.test("textes de clôture : aucune promesse de retour, un emoji au plus, reconnus comme fin, sans répétition", () => {
  for (const t of BUDGET_CLOSINGS) {
    assert(!RETURN_PROMISE.test(t), t);
    assert(!mentionsPaidContent(t), t);
    assert((t.match(/\p{Extended_Pictographic}/gu) ?? []).length <= 1, t);
    assert(alreadyClosing(t), t);
  }
  assertEquals(pickBudgetClosing([BUDGET_CLOSINGS[0]]), BUDGET_CLOSINGS[1]);
  assert(!alreadyClosing("Tu as un nom pour tes chats ?"));
  assert(!alreadyClosing("Attends-moi une seconde."));
});
