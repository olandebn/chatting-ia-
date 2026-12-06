// Tests « Pas payé » sur le moteur réel (runTurn), dépendances simulées : aucun réseau, aucun message Telegram.
// deno test functions/worker/notpaid_test.ts
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { type Deps, runTurn, TelegramSendError, type TurnState } from "./engine.ts";

type Calls = { sent: string[]; media: number; llm: number; suspended: { kind: string; reason: string }[]; refusals: string[]; logs: string[] };

function deps(opts: { suspendedBeforeSend?: boolean; llmText?: string } = {}): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], media: 0, llm: 0, suspended: [], refusals: [], logs: [] };
  const blocked = () => {
    const e = new TelegramSendError("IA suspendue pour ce contact : envoi bloqué", true) as TelegramSendError & { suspended: boolean };
    e.suspended = true;
    return e;
  };
  const d: Deps = {
    replyId: 1,
    async llm() { calls.llm++; return opts.llmText ?? "Coucou, je suis là 🙂"; },
    async offer() { return null; },
    async sendText(t) { if (opts.suspendedBeforeSend) throw blocked(); calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { if (opts.suspendedBeforeSend) throw blocked(); calls.media++; return { message_id: 200 }; },
    async reserve() { return true; },
    async log(e) { calls.logs.push(`${e.action}:${e.status}`); },
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track() {},
    async sleep() {},
    async recordRefusal(r) { calls.refusals.push(`${r.scope}:${r.kind}`); return { cancelled: 0 }; },
    async setStatus() {},
    async suspendAI(s) { calls.suspended.push(s); return { cancelled: 2 }; },
  };
  return { d, calls };
}

function state(text: string, extra: Partial<TurnState> = {}): TurnState {
  const at = new Date().toISOString();
  return {
    mode: "auto", batch: [{ role: "contact", text, at }], recent: [{ role: "ai", text: "Coucou !", at }, { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 2, commercial: { status: "OFFER_SENT", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: true, lastOfferId: 7, ...extra,
  };
}

Deno.test("1-2. refus explicite : IA suspendue, refus journalisé, aucun envoi, aucun appel IA", async () => {
  for (const text of ["Je ne veux pas payer.", "C'est trop cher, non merci.", "Je veux juste discuter, pas acheter."]) {
    const { d, calls } = deps();
    const r = await runTurn(d, state(text));
    assertEquals(r.outcome, "skipped", text);
    assertEquals(calls.suspended.length, 1, text);
    assertEquals(calls.sent.length, 0, text);
    assertEquals(calls.media, 0, text);
    assertEquals(calls.llm, 0, text);
    assert(calls.refusals[0].startsWith("commercial:not_paid:"), text);
    assert(calls.logs.includes("SUSPEND_AI:executed"), text);
    assert(r.reason?.includes("Pas payé"), text);
  }
});

Deno.test("3. client intéressé : reste en automatique", async () => {
  const { d, calls } = deps();
  const r = await runTurn(d, state("C'est combien le pack ?", { offerPending: false, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] } }));
  assertEquals(calls.suspended.length, 0);
  assert(r.outcome !== "skipped" || !r.reason?.includes("Pas payé"));
});

Deno.test("4. retard ou difficulté de paiement : aucune suspension", async () => {
  for (const text of ["Je paierai demain", "Je n'ai pas encore payé", "Je n'ai pas de carte bancaire", "Pas maintenant"]) {
    const { d, calls } = deps();
    await runTurn(d, state(text));
    assertEquals(calls.suspended.length, 0, text);
  }
});

Deno.test("9. demande d'arrêt : règle « ne plus contacter » appliquée, distincte de « Pas payé »", async () => {
  const { d, calls } = deps();
  await runTurn(d, state("ne me contacte plus, je veux pas payer"));
  assertEquals(calls.suspended.length, 0);
  assertEquals(calls.refusals[0], "all:do_not_contact");
});

Deno.test("10. suspension tombée pendant la génération : l'envoi est bloqué, rien ne part, pas d'excuse ni de nouvel essai", async () => {
  const { d, calls } = deps({ suspendedBeforeSend: true });
  await assertRejects(() => runTurn(d, state("coucou ça va ?", { offerPending: false })), Error, "IA suspendue");
  assertEquals(calls.sent.length, 0);
  assertEquals(calls.media, 0);
});

Deno.test("refus court sans offre en cours : aucune suspension (contexte insuffisant)", async () => {
  const { d, calls } = deps();
  await runTurn(d, state("non merci", { offerPending: false }));
  assertEquals(calls.suspended.length, 0);
});
