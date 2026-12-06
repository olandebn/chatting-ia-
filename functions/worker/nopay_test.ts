// deno test functions/worker/nopay_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { classifyNoPay, detectResumeRequest } from "./nopay.ts";

const suspends = (t: string, offerPending = false) => classifyNoPay(t, { offerPending }).suspend;

Deno.test("refus explicites de la spécification : suspension", () => {
  for (const t of [
    "Je ne veux pas payer.",
    "J'achèterai rien.",
    "C'est trop cher, non merci.",
    "Je ne suis pas intéressé par tes photos payantes.",
    "Je veux juste discuter, pas acheter.",
    "Je n'ai pas envie de dépenser de l'argent.",
  ]) assert(suspends(t), `devrait suspendre : ${t}`);
});

Deno.test("variantes SMS et formulations proches : suspension", () => {
  for (const t of ["jveux pas payer", "je paierai jamais", "j'achete rien moi", "pas question de payer", "non merci sans moi, trop cher", "je vais rien t'acheter"])
    assert(suspends(t), `devrait suspendre : ${t}`);
});

Deno.test("cas piégeux de la spécification : jamais de suspension", () => {
  const cases: [string, string][] = [
    ["Je paierai demain", "interest"],
    ["C'est combien ?", "price_question"],
    ["Je n'ai pas de carte bancaire", "payment_difficulty"],
    ["Pas maintenant", "postpone"],
    ["Je n'ai pas encore payé", "payment_info"],
  ];
  for (const [t, signal] of cases) {
    const d = classifyNoPay(t, { offerPending: true });
    assertEquals(d.suspend, false, t);
    assertEquals(d.signal, signal, t);
  }
});

Deno.test("un report l'emporte sur un refus apparent", () => {
  assertEquals(suspends("je paye pas maintenant, plus tard"), false);
  assertEquals(suspends("je veux pas payer ce soir, demain plutôt", true), false);
  assertEquals(suspends("trop cher pour l'instant"), false);
});

Deno.test("absence d'achat ou conversation neutre : aucune suspension", () => {
  for (const t of ["coucou ça va ?", "t'es trop belle", "je regarde", "ok", "merci", "j'ai pas d'argent ce mois ci, plus tard", "trop cher"])
    assertEquals(suspends(t, true), false, t);
});

Deno.test("refus court : suspension uniquement après une offre", () => {
  assertEquals(suspends("non merci", true), true);
  assertEquals(suspends("non merci", false), false);
  assertEquals(suspends("pas intéressé", true), true);
  assertEquals(suspends("pas intéressé", false), false);
  // « pas intéressé par le foot » n'est pas un refus commercial
  assertEquals(suspends("pas intéressé par le foot", true), false);
});

Deno.test("demande de reprise après refus : détectée, jamais confondue avec un refus", () => {
  assert(detectResumeRequest("finalement je veux acheter"));
  assert(detectResumeRequest("c'est combien le pack ?"));
  assert(detectResumeRequest("j'ai changé d'avis"));
  assertEquals(detectResumeRequest("je veux toujours pas payer"), false);
  assertEquals(detectResumeRequest("coucou"), false);
});
