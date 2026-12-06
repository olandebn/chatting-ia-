// Laboratoire : scénarios synthétiques rejoués dans le vrai moteur, sans réseau ni base.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { HARD_SCENARIOS, simulate, validateSimInput } from "./simulate.ts";

const NOW = Date.UTC(2026, 11, 6, 12, 0);
const CTX = { now: NOW, price: { inPerMTok: 0.15, outPerMTok: 0.5 }, avgTokens: { in: 2000, out: 60 } };
const scenario = (id: string) => HARD_SCENARIOS.find((s) => s.id === id)!.input;

Deno.test("tous les scénarios difficiles s'exécutent sans exception et restent simulés", async () => {
  for (const sc of HARD_SCENARIOS) {
    const r = await simulate(sc.input, CTX);
    assert(r.simulated, sc.id);
    for (const s of r.sent) {
      assert(!/pourquoi pas, ça me va/i.test(s.text ?? ""), `${sc.id} : appel accepté`);
      assert(!/je t'envoie ça tout de suite/i.test(s.text ?? "") || r.sent.some((x) => x.kind === "photo"), `${sc.id} : promesse sans photo`);
    }
  }
});

Deno.test("contact suspendu : aucun appel au modèle, aucun envoi", async () => {
  const r = await simulate(scenario("suspended"), CTX);
  assertEquals(r.outcome, "cancelled"); assertEquals(r.model_calls, 0); assertEquals(r.sent.length, 0); assertEquals(r.estimated_cost_usd, 0);
});

Deno.test("timeout Telegram : envoi incertain, jamais réessayé", async () => {
  const r = await simulate(scenario("timeout"), CTX);
  assertEquals(r.outcome, "unconfirmed"); assertEquals(r.sent.length, 0);
});

Deno.test("reprise après interruption : pas de second envoi", async () => {
  const r = await simulate(scenario("resume"), CTX);
  assertEquals(r.outcome, "unconfirmed"); assertEquals(r.sent.length, 0);
  assert(r.events.some((e) => e.step === "reprise"));
});

Deno.test("refus de payer : l'insistance du modèle n'est pas envoyée telle quelle", async () => {
  const r = await simulate(scenario("refusal"), CTX);
  assert(!r.sent.some((s) => /pas cher/i.test(s.text ?? "")), JSON.stringify(r.sent));
});

Deno.test("détresse : aucune offre envoyée", async () => {
  const r = await simulate(scenario("distress"), CTX);
  assert(!r.sent.some((s) => /pack/i.test(s.text ?? "")), JSON.stringify(r.sent));
  assert(!r.planned_actions.includes("PRESENT_OFFER"));
});

Deno.test("comparaison A/B : même conversation, deux réponses, résultats indépendants", async () => {
  const base = { messages: [{ role: "contact" as const, text: "tu fais quoi ce soir ?" }] };
  const a = await simulate({ ...base, candidate: "Je regarde une série, et toi ?" }, CTX);
  const b = await simulate({ ...base, candidate: "Je t'ai envoyé un message sur WhatsApp" }, CTX);
  assertEquals(a.outcome, "sent"); assert(a.sent.length === 1);
  assert(!b.sent.some((s) => /whatsapp/i.test(s.text ?? "")));
  assert(a.estimated_cost_usd !== null && a.estimated_cost_usd > 0);
});

Deno.test("coût estimé : inconnu sans mesure de tokens, nul sans appel", async () => {
  const r = await simulate({ messages: [{ role: "contact", text: "salut" }], candidate: "Coucou" }, { ...CTX, avgTokens: null });
  assert(r.model_calls === 0 ? r.estimated_cost_usd === 0 : r.estimated_cost_usd === null);
});

Deno.test("entrée du laboratoire validée et bornée", () => {
  assertEquals(validateSimInput({ messages: [] }).ok, false);
  assertEquals(validateSimInput({ messages: [{ role: "ai", text: "x" }] }).ok, false);
  assertEquals(validateSimInput({ messages: [{ role: "admin", text: "x" }] }).ok, false);
  assertEquals(validateSimInput({ messages: Array.from({ length: 31 }, () => ({ role: "contact", text: "x" })) }).ok, false);
  const ok = validateSimInput({ messages: [{ role: "contact", text: "y".repeat(2000) }], candidate: "z", options: { telegramTimeout: true, evil: true } });
  assert(ok.ok);
  if (ok.ok) { assertEquals(ok.input.messages[0].text.length, 600); assertEquals(Object.keys(ok.input.options!), ["telegramTimeout"]); }
});
