// Anti-répétition : une phrase déjà envoyée 10 à 20 réponses plus tôt n'est plus renvoyée mot pour mot.
// IA et Telegram simulés, données synthétiques.
// deno test --allow-read functions/worker/antirepeat_test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { type Deps, runTurn, type TurnState } from "./engine.ts";
import type { Msg } from "./understand.ts";

const T0 = Date.parse("2026-12-05T20:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();

const REPEATED = "Tu me fais trop rire toi, sérieusement.";
const FRESH = "Raconte-moi ta journée, j'ai envie de savoir.";

function history(repeatedAgo: number): Msg[] {
  // Conversation rapide : 16 échanges, la phrase répétée a été envoyée « repeatedAgo » réponses plus tôt.
  const out: Msg[] = [];
  for (let i = 16; i >= 1; i--) {
    out.push({ role: "contact", text: `message ${i}`, at: at(-i * 40 - 20) });
    out.push({ role: "ai", text: i === repeatedAgo ? REPEATED : `Réponse variée numéro ${i} pour la conversation.`, at: at(-i * 40) });
  }
  return out;
}

async function turn(repeatedAgo: number) {
  const outputs = [REPEATED, FRESH];
  const sent: string[] = [];
  let llmCalls = 0;
  const d: Deps = {
    replyId: 1,
    async llm() { llmCalls++; return outputs.shift() ?? null; },
    async offer() { return null; },
    async sendText(t) { sent.push(t); return { message_id: 1 }; },
    async sendMedia() { throw new Error("non"); },
    async reserve() { return true; },
    async log() {},
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track() {},
    async sleep() {},
  };
  const batch: Msg[] = [{ role: "contact", text: "haha t'es drôle", at: at(0) }];
  const s: TurnState = {
    mode: "auto", batch, recent: [...history(repeatedAgo), ...batch], freeMediaEnabled: false, catalog: [], deliveries: [],
    declined: false, now: T0, random: () => 0, underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
  };
  const r = await runTurn(d, s);
  return { r, sent, llmCalls };
}

Deno.test("anti-répétition : phrase envoyée 12 réponses plus tôt → reformulée (ancienne fenêtre : 8 réponses)", async () => {
  const { r, sent, llmCalls } = await turn(12);
  assertEquals(r.outcome, "sent");
  assertEquals(sent, [FRESH]);
  assertEquals(llmCalls, 2, "une seule régénération");
});

Deno.test("anti-répétition : toujours actif pour une répétition récente (3 réponses plus tôt)", async () => {
  const { sent } = await turn(3);
  assertEquals(sent, [FRESH]);
});

Deno.test("anti-répétition : aucune régénération inutile quand rien n'est répété", async () => {
  const { sent, llmCalls } = await turn(999);
  assertEquals(sent, [REPEATED]);
  assertEquals(llmCalls, 1);
});

// ---------- Formules courtes : jamais bloquées (sinon l'IA se tait) ----------
import { qualityFix } from "./v4.ts";

const PAST = [
  "Oui 😊", "Merci beaucoup !", "Bonne nuit", "Tu me fais trop rire toi, sérieusement.",
  "Merci", "oui", "bonne nuit toi", "J'ai passé une super journée au soleil, et toi ?",
];

for (const short of ["oui", "Oui !", "merci", "Merci beaucoup !", "bonne nuit", "Bonne nuit toi 😘"]) {
  Deno.test(`anti-répétition : « ${short} » déjà dit plusieurs fois → envoyé quand même`, () => {
    const q = qualityFix(short, PAST);
    assertEquals(q.issues.includes("near_duplicate"), false);
    assertEquals(q.issues.includes("repeated_sentence"), false);
    assertEquals(typeof q.text, "string");
  });
}

Deno.test("anti-répétition : « oui » au tour suivant d'un « oui » → envoyé (moteur complet, une seule génération)", async () => {
  const sent: string[] = [];
  let llmCalls = 0;
  const d: Deps = {
    replyId: 2,
    async llm() { llmCalls++; return "oui"; },
    async offer() { return null; },
    async sendText(t) { sent.push(t); return { message_id: 2 }; },
    async sendMedia() { throw new Error("non"); },
    async reserve() { return true; },
    async log() {},
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track() {},
    async sleep() {},
  };
  const batch: Msg[] = [{ role: "contact", text: "tu as aimé le film ?", at: at(0) }];
  const recent: Msg[] = [
    { role: "contact", text: "t'es là ?", at: at(-60) },
    { role: "ai", text: "oui", at: at(-50) },
    ...batch,
  ];
  const r = await runTurn(d, {
    mode: "auto", batch, recent, freeMediaEnabled: false, catalog: [], deliveries: [],
    declined: false, now: T0, random: () => 0, underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
  });
  assertEquals(r.outcome, "sent");
  assertEquals(sent, ["oui"]);
  assertEquals(llmCalls, 1);
});

Deno.test("anti-répétition : phrase moyenne (4 à 6 mots) répétée juste avant → bloquée ; 10 réponses plus tôt → acceptée", () => {
  const mid = "Moi aussi j'ai hâte !";
  const recentHit = ["Réponse a", mid, "Réponse b"];
  assertEquals(qualityFix(mid, recentHit).text, null);
  const far = [...Array.from({ length: 9 }, (_, i) => `Réponse différente numéro ${i} ici.`), mid];
  assertEquals(qualityFix(mid, far).issues.includes("near_duplicate"), false);
});

Deno.test("anti-répétition : phrase longue répétée 15 réponses plus tôt → toujours bloquée", () => {
  const long = "Tu me fais trop rire toi, sérieusement, je ne m'y attendais pas.";
  const past = [...Array.from({ length: 14 }, (_, i) => `Réponse différente numéro ${i} pour la discussion.`), long];
  assertEquals(qualityFix(long, past).text, null);
});

import { finalCheck } from "./truth.ts";
Deno.test("contrôle final : répétition exacte d'une phrase longue bloquée, formule courte acceptée", () => {
  const past = ["oui", "Bonne nuit", "J'adore quand tu me racontes ta journée comme ça."];
  assertEquals(finalCheck("J'adore quand tu me racontes ta journée comme ça.", past).issues, ["exact_repeat"]);
  assertEquals(finalCheck("oui", past).text, "oui");
  assertEquals(finalCheck("Bonne nuit", past).text, "Bonne nuit");
});
