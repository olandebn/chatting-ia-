// Finalisation V6 : compréhension des messages courts, négations, actions inventées, identité, mémoire longue.
// Données 100 % synthétiques, aucun réseau. deno test functions/worker/v6_final_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { analyzeBatch, isIdentityQuestion, type Msg, normalizeFr } from "./understand.ts";
import { classifyIntent } from "./v4.ts";
import { FALLBACKS, validateClaims } from "./actions.ts";
import { decideTurn, type TurnState } from "./engine.ts";
import { emptyMemory, memoryRow, updateMemory } from "./memory.ts";

const T0 = Date.UTC(2026, 11, 6, 12);
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const c = (text: string, s = 0): Msg => ({ role: "contact", text, at: at(s) });
const ai = (text: string, s = -60): Msg => ({ role: "ai", text, at: at(s) });
const analyze = (text: string, ctx: Msg[] = []) => analyzeBatch([c(text)], [...ctx, c(text)]);
const ASKED: Msg[] = [c("tu peux m'envoyer une photo ?", -120), ai("laquelle tu voudrais ?")];
const NO_CLAIM = { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false };

Deno.test("compréhension : la liste du propriétaire", () => {
  assertEquals(analyze("Tes photos").media, "photo");
  assertEquals(analyze("Tu peux m'envoyer une photo ?").media, "photo");
  assertEquals(analyze("De devant", ASKED).photoSpec, ["front"]);
  assertEquals(analyze("Miroir", ASKED).photoSpec, ["mirror"]);
  assertEquals(analyze("Selfie", ASKED).photoSpec, ["selfie"]);
  assert(analyze("Ranvoi", ASKED).resend);
  assert(analyze("J'ai rien reçu", ASKED).notReceived);
  assert(normalizeFr("Set quoi").startsWith("c'est quoi"));
  assert(analyze("Je l'attends", ASKED).followUp, "« je l'attends » relance la demande en cours");
  assert(analyze("je l'attends toujours", ASKED).followUp);
  assertEquals(analyze("C'est combien ?").intent.intent, "price_question");
});

Deno.test("négation : « pas de photo » n'est jamais une demande ; un reproche en reste une", () => {
  for (const t of ["pas de photo merci", "non pas de selfie", "j'ai pas besoin de photo", "sans photo stp"]) {
    assert(classifyIntent(normalizeFr(t)).intent !== "photo_request", t);
    assertEquals(analyze(t).media, null, t);
  }
  assertEquals(classifyIntent(normalizeFr("pourquoi tu m'envoies pas de photo ?")).intent, "photo_request");
  assertEquals(analyze("pourquoi tu m'envoies pas de photo ?").media, "photo");
});

Deno.test("actions inventées : appel passé, manqué, rappel, paiement, livraison — toutes bloquées", () => {
  const lies: [string, string][] = [
    ["je t'ai appelé tout à l'heure", "call"], ["j'ai vu ton appel manqué", "call"], ["j'ai essayé de t'appeler", "call"],
    ["tu as raté mon appel", "call"], ["je te rappelle ce soir", "call"], ["on s'appelle ce soir ?", "call"],
    ["ton virement est arrivé", "payment_received"], ["j'ai bien reçu ton paiement", "payment_received"],
    ["je t'ai livré le pack", "delivered"], ["ta commande est livrée", "delivered"], ["je t'enverrai le pack après", "delivered"],
    ["c'est envoyé ✅", "delivered"], ["je viens de te renvoyer la photo", "photo_sent"],
  ];
  for (const [t, kind] of lies) assert(validateClaims(t, NO_CLAIM).violations.includes(kind as never), `${t} → ${kind}`);
});

Deno.test("paiement réellement confirmé : le remerciement passe", () => {
  assertEquals(validateClaims("merci pour ton paiement 😊", { ...NO_CLAIM, paymentConfirmed: true }).violations, []);
});

Deno.test("phrases ordinaires : jamais coupées", () => {
  for (const t of ["c'est parti pour une soirée film 😄", "tu as fait un bon achat ?", "ton message est bien arrivé 😊", "je t'envoie plein de bisous", "salut ça va ?"]) {
    assertEquals(validateClaims(t, NO_CLAIM).violations, [], t);
  }
});

Deno.test("identité : jamais « je suis une vraie personne »", () => {
  for (const t of ["oui je suis une vraie personne", "je ne suis pas une IA", "je suis réelle 😘", "c'est bien moi qui t'écris"]) {
    assert(validateClaims(t, NO_CLAIM).violations.includes("human_claim"), t);
  }
  // Réponse honnête quand la personne en parle ; sans question, le rappel est retiré (conversation_claims_test.ts).
  assertEquals(validateClaims("je suis une créatrice virtuelle, aidée par une IA", { ...NO_CLAIM, identityAsked: true }).violations, []);
  for (const f of FALLBACKS.identity) assertEquals(validateClaims(f, { ...NO_CLAIM, identityAsked: true }).violations, [], f);
});

function turn(batch: Msg[], recent: Msg[] = []): TurnState {
  return { mode: "auto", batch, recent: [...recent, ...batch], freeMediaEnabled: false, catalog: [], deliveries: [], declined: false,
    now: T0, random: () => 0, underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1 };
}

Deno.test("identité : question directe → réponse transparente fixe, sans appel IA, variée", () => {
  for (const q of ["t'es une IA ?", "tu es un bot ?", "are you a bot?", "tu es une vraie personne ?", "est-ce que tu es réelle"]) assert(isIdentityQuestion(q), q);
  for (const q of ["tu es belle", "t'es réelle ment drôle", "c'est réel ton tatouage ?"]) assert(!isIdentityQuestion(q), q);
  const p1 = decideTurn(turn([c("t'es une IA ?")]));
  assert(p1.fixedText && /virtuel/.test(p1.fixedText) && /IA/.test(p1.fixedText));
  const p2 = decideTurn(turn([c("t'es un bot ?")], [ai(p1.fixedText!)]));
  assert(p2.fixedText && p2.fixedText !== p1.fixedText, "pas deux fois la même phrase");
  const long = decideTurn(turn([c("j'ai passé une super journée au travail, on a fini tard avec les collègues, et je me demandais : tu es une IA ou pas ?")]));
  assertEquals(long.fixedText, null);
  assert(long.guidance.some((g) => /créatrice virtuelle/.test(g)));
});

Deno.test("mémoire : conversation longue (300 messages) correcte, fenêtre récente rapide, sans mélange entre contacts", () => {
  const long: Msg[] = [];
  for (let i = 0; i < 300; i++) long.push(i % 2 ? ai(`message ${i}`, -6000 + i * 10) : c(`message ${i}`, -6000 + i * 10));
  long.push(c("je m'appelle Karim", -5), c("je peux t'appeler ?", -4));
  const a = updateMemory(emptyMemory(), long, T0);
  // Le worker ne relit que la fenêtre récente (40 messages) : coût mesuré ~35 ms, sans aucun appel NoTrack.
  updateMemory(emptyMemory(), long.slice(-40), T0);
  const t = performance.now();
  updateMemory(a, long.slice(-40), T0);
  assert(performance.now() - t < 250, "mise à jour rapide sur la fenêtre récente");
  assertEquals(a.facts.name?.value, "Karim");
  const b = updateMemory(emptyMemory(), [c("my name is John", -5)], T0);
  assertEquals(b.facts.name?.value, "John");
  assertEquals(memoryRow(1, "u", a).chat_id, 1);
  assertEquals(memoryRow(2, "u", b).chat_id, 2);
  assert(!JSON.stringify(memoryRow(2, "u", b)).includes("Karim"), "aucun mélange");
});

Deno.test("mémoire : reprise après plusieurs jours, demande expirée mais sujets clos conservés", () => {
  const first = updateMemory(emptyMemory(), [c("je m'appelle Karim", -10), c("je peux t'appeler ?", -9), c("une photo de dos stp", -8)], T0);
  assert(first.pending);
  const fiveDays = T0 + 5 * 864e5;
  const later = updateMemory(first, [{ role: "contact", text: "coucou ça fait longtemps", at: new Date(fiveDays).toISOString() }], fiveDays);
  assertEquals(later.facts.name?.value, "Karim");
  assertEquals(later.pending, null, "la demande de photo de plus de 48 h n'est plus « en attente »");
  assert(later.avoid.some((x) => x.value === "call_asked"));
});
