// Fausses annonces de photo et notes internes : cas réels relevés en production (6 déc. 2026, textes de l'IA uniquement).
// deno test functions/worker/photo_claims_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { photoClaimKinds, validateClaims } from "./actions.ts";
import { type Deps, runTurn, type TurnState } from "./engine.ts";
import { FALSE_CLAIM_NOTE, stripInternalNotes } from "./truth.ts";

const BASE = { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false };

Deno.test("annonces envoyées sans photo : détectées (dans une discussion sur une photo)", () => {
  for (const t of [
    "Ah, tu es gourmand ! 😂 Je t'envoie quelque chose de spécial. Tiens, celui-ci.",
    "Ah, scusa! 🤭 Forse c'è stato un piccolo ritardo. Te la mando subito, aspetta un attimo!",
    "Voilà, regarde bien 😉",
    "voilà 📸",
    "Ah oui c'est vrai, j'avais oublié 😅 Tiens, regarde celle-ci",
    "Ah mince, j'ai oublié de les joindre 😅 Tiens, voici !",
    "Voilà 🤭 J’espère que tu vas aimer.",
    "T’es patient maintenant ? 🤭 J’envoie la photo.",
    "C'est en route 😊",
    "Alors, c'est parti 🤭",
  ]) assert(validateClaims(t, { ...BASE, photoContext: true }).violations.some((v) => v.startsWith("photo")), t);
  // Hors contexte photo, les formulations explicites restent détectées.
  for (const t of ["Je t'envoie quelque chose de spécial.", "J’envoie la photo.", "Te la mando subito"]) assert(photoClaimKinds(t, false).length > 0, t);
});

Deno.test("pas de faux positif : phrases ordinaires hors discussion sur une photo", () => {
  for (const t of [
    "Allez, c'est parti pour une bonne soirée 😊", "J'aime bien regarder les matchs, c'est dynamique ⚽️",
    "Je t'envoie plein de bisous 😘", "Une petite photo par jour, et tu as déjà eu la tienne aujourd'hui 😉",
    "Je n'ai pas d'autre photo à t'envoyer pour l'instant, désolée.", "Tu es en route pour le travail ?",
  ]) assertEquals(validateClaims(t, BASE).violations, [], t);
});

Deno.test("notes internes : jamais envoyées, le reste du message est conservé", () => {
  assertEquals(stripInternalNotes(`ah ok mdr tu es déjà au lit 😂 tien c'est une tenue sympa ${FALSE_CLAIM_NOTE}`), "ah ok mdr tu es déjà au lit 😂 tien c'est une tenue sympa");
  assertEquals(stripInternalNotes("coucou [NOTE SYSTÈME : tronquée"), "coucou");
  assertEquals(stripInternalNotes("[Photo envoyée] voilà 📸"), "voilà 📸");
  assertEquals(stripInternalNotes(FALSE_CLAIM_NOTE), null);
  assertEquals(stripInternalNotes("Je te raconte [en vrai] ma journée"), "Je te raconte [en vrai] ma journée");
});

type Calls = { sent: string[]; llm: number; tracks: string[] };
function deps(replies: string[]): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], llm: 0, tracks: [] };
  const d: Deps = {
    replyId: 1,
    async llm() { return replies[calls.llm++] ?? null; },
    async offer() { return null; },
    async sendText(t) { calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { return { message_id: 200 }; },
    async reserve() { return true; }, async log() {}, async newContactMessagesSince() { return 0; },
    async handoff() {}, async markDeclined() {}, async sleep() {},
    async track(kind, detail) { calls.tracks.push(kind === "quality_fix" ? `quality_fix:${(detail as any).issues}` : kind); },
    async recordRefusal() { return { cancelled: 0 }; }, async setStatus() {},
    async suspendAI() { return { cancelled: 0 }; }, async suspendBudget() { return { cancelled: 0 }; },
  };
  return { d, calls };
}
function state(text: string): TurnState {
  const at = new Date().toISOString();
  return {
    mode: "auto", batch: [{ role: "contact", text, at }],
    recent: [{ role: "contact", text: "salut", at }, { role: "ai", text: "Coucou !", at }, { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 2, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null,
  };
}

Deno.test("annonce bloquée puis régénération « Voilà, regarde bien » : rien de faux n'est envoyé", async () => {
  const { d, calls } = deps(["Je t'envoie une photo tout de suite 😘", "Voilà, regarde bien 😉"]);
  await runTurn(d, state("tu fais quoi ce soir ?"));
  assertEquals(calls.llm, 2);
  assert(!calls.sent.some((t) => /voil|tiens|voici/i.test(t)), JSON.stringify(calls.sent));
  assert(calls.tracks.includes("claim_blocked"));
});

Deno.test("régénération honnête après un blocage : elle part", async () => {
  const { d, calls } = deps(["Je t'envoie une photo tout de suite 😘", "Je n'ai pas d'autre photo à t'envoyer pour l'instant, désolée. Et toi, ta soirée ?"]);
  await runTurn(d, state("tu fais quoi ce soir ?"));
  assertEquals(calls.sent, ["Je n'ai pas d'autre photo à t'envoyer pour l'instant, désolée. Et toi, ta soirée ?"]);
});

Deno.test("note interne recopiée par le modèle : retirée avant l'envoi et signalée", async () => {
  const { d, calls } = deps([`haha tu es déjà au lit 😂 et toi, bonne journée ? ${FALSE_CLAIM_NOTE}`]);
  await runTurn(d, state("je suis au lit mdr"));
  assertEquals(calls.sent.length, 1);
  assert(!calls.sent[0].includes("NOTE"), calls.sent[0]);
  assert(calls.tracks.includes("quality_fix:internal_note"));
});
