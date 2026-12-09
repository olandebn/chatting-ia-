// Reproduit la panne des 7–9 déc. : la réservation de la clôture budget utilisait une action absente de
// conversation_actions_action_check ; la base refusait la ligne, le tour échouait sans réponse ni suspension,
// et chaque nouveau message du contact recommençait. Aucun réseau, aucun message réel.
// deno test --allow-read functions/worker/action_constraint_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type ActionLog, type Deps, runTurn, type TurnState } from "./engine.ts";
import { budgetDecision, DEFAULT_PROFIT, type ProfitSettings } from "./profit.ts";

const MIGRATIONS = new URL("../../supabase/migrations/", import.meta.url);

// Liste autorisée par la DERNIÈRE migration qui redéfinit la contrainte (l'ordre des noms est l'ordre d'application).
function allowedActions(): Set<string> {
  const files = [...Deno.readDirSync(MIGRATIONS)].map((e) => e.name).filter((n) => n.endsWith(".sql")).sort();
  let last: Set<string> | null = null;
  for (const f of files) {
    const sql = Deno.readTextFileSync(new URL(f, MIGRATIONS));
    const m = sql.match(/add constraint conversation_actions_action_check check \(action in \(([\s\S]*?)\)\)/i);
    if (m) last = new Set([...m[1].matchAll(/'([A-Z_]+)'/g)].map((x) => x[1]));
  }
  if (!last) throw new Error("contrainte introuvable");
  return last;
}
const ALLOWED = allowedActions();

// Même règle que core.ts : l'action est le 2e segment de l'identifiant ; la base refuse une action inconnue.
const actionOf = (op: string) => op.split(":")[1];

const T0 = Date.parse("2026-12-08T01:00:00Z");
const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", maxCalls: 15, maxUsd: 0.03, interestFactor: 2, engagedFactor: 3, softOfferEnabled: true };
const OVER = budgetDecision(ON, { calls: 15, usd: 0.02, confirmedPurchase: false, interest: false });

type Mock = Deps & { sent: string[]; logs: ActionLog[]; rejectedLogs: string[]; suspended: string[]; reserved: Set<string> };
function mock(reserveImpl?: (op: string) => Promise<boolean>): Mock {
  let mid = 1;
  const m: Mock = {
    replyId: 5455, sent: [], logs: [], rejectedLogs: [], suspended: [], reserved: new Set(),
    async llm() { return "ah oui raconte"; },
    async offer() { return null; },
    async sendText(t) { m.sent.push(t); return { message_id: ++mid }; },
    async sendMedia() { return { message_id: ++mid }; },
    reserve: reserveImpl ?? (async (op) => {
      if (!ALLOWED.has(actionOf(op))) throw new Error(`Réservation d'action impossible : new row for relation "conversation_actions" violates check constraint "conversation_actions_action_check"`);
      if (m.reserved.has(op)) return false; m.reserved.add(op); return true;
    }),
    async log(e) { if (!ALLOWED.has(e.action)) m.rejectedLogs.push(e.action); else m.logs.push(e); },
    async newContactMessagesSince() { return 0; },
    async handoff() {}, async markDeclined() {}, async track() {}, async sleep() {},
    async recordRefusal() { return { cancelled: 0 }; }, async setStatus() {},
    async suspendAI() { return { cancelled: 0 }; },
    async suspendBudget(reason) { m.suspended.push(reason); return { cancelled: 0 }; },
  };
  return m;
}
function state(text: string): TurnState {
  const batch = [{ role: "contact" as const, text, at: new Date(T0).toISOString() }];
  return {
    mode: "auto", batch, recent: [{ role: "ai", text: "coucou toi", at: new Date(T0 - 60_000).toISOString() }, ...batch],
    freeMediaEnabled: true, catalog: [], deliveries: [], declined: false, now: T0, random: () => 0,
    underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
    commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] }, offerPending: false, lastOfferId: null,
    budget: OVER,
  };
}

Deno.test("budget atteint : la clôture est réservée avec une action acceptée par la base, puis la suspension a lieu", async () => {
  const m = mock();
  const r = await runTurn(m, state("et toi tu fais quoi ce soir"));
  assertEquals(r.outcome, "sent");
  assertEquals(m.sent.length, 1);
  assertEquals(m.suspended.length, 1);
  for (const op of m.reserved) assert(ALLOWED.has(actionOf(op)), op);
});

Deno.test("réservation refusée par la base : le tour ne plante plus, le contact est suspendu sans message", async () => {
  const m = mock(async () => { throw new Error("Réservation d'action impossible : contrainte"); });
  const r = await runTurn(m, state("tu es là ?"));
  assertEquals(r.outcome, "skipped");
  assertEquals(m.sent, []);
  assertEquals(m.suspended.length, 1);
});

Deno.test("journal : les actions écrites par le moteur sont toutes autorisées par la contrainte", async () => {
  const m = mock();
  await runTurn(m, state("et toi tu fais quoi ce soir"));
  assertEquals(m.rejectedLogs, []);
  assert(ALLOWED.has("SUSPEND_AI") && ALLOWED.has("SUSPEND_AI_BUDGET"));
});

Deno.test("code : chaque action littérale et chaque identifiant d'opération du worker figure dans la contrainte", () => {
  const dir = new URL("./", import.meta.url);
  const missing: string[] = [];
  for (const e of Deno.readDirSync(dir)) {
    if (!e.name.endsWith(".ts") || e.name.endsWith("_test.ts")) continue;
    const src = Deno.readTextFileSync(new URL(e.name, dir));
    for (const x of src.matchAll(/action: "([A-Z_]+)"/g)) if (!ALLOWED.has(x[1])) missing.push(`${e.name}: ${x[1]}`);
    for (const x of src.matchAll(/replyId\}:([A-Z_]+)/g)) if (!ALLOWED.has(x[1])) missing.push(`${e.name}: ${x[1]}`);
  }
  assertEquals(missing, []);
});
