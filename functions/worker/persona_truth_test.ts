// Personnalité d'Elyna : chaleureuse, sans relation réelle inventée ni promesse de paiement non vérifiée.
// Phrases réelles anonymisées des 8–9 déc. Aucun réseau, aucun envoi.
// deno test functions/worker/persona_truth_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type ClaimContext, FALLBACKS, validateClaims } from "./actions.ts";

const BASE: ClaimContext = { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false };
const v = (t: string, extra: Partial<ClaimContext> = {}) => validateClaims(t, { ...BASE, ...extra });

Deno.test("déclarations d'amour et relation de couple inventées : retirées", () => {
  for (const t of ["je t'aime mon chéri 😘", "je t'aime aussi 🥰", "oui, on est ensemble 🥰", "Je suis amoureuse de toi", "je suis ta copine maintenant", "il n'y a que toi", "tu es l'homme de ma vie", "je n'aime que toi"]) {
    const r = v(t);
    assert(r.violations.includes("relationship_claim"), t);
    assertEquals(r.text, "", t);
  }
});

Deno.test("la tendresse reste possible : « je t'aime bien », compliments, complicité", () => {
  for (const t of ["je t'aime bien aussi 🥰", "t'es adorable", "j'adore discuter avec toi", "tu me fais rire 😂", "c'est trop mignon"]) {
    assertEquals(v(t).violations, [], t);
  }
});

Deno.test("seule la phrase fautive disparaît, le reste de la réponse est gardé", () => {
  const r = v("Ah c'est gentil. On est ensemble maintenant.");
  assertEquals(r.text, "Ah c'est gentil.");
});

Deno.test("moyens de paiement affirmés sans vérification : retirés", () => {
  for (const t of ["pas de souci, les prépayés marchent aussi 😘", "PayPal ça marche aussi", "Tu peux payer comme tu veux.", "Orange Money ça passe"]) {
    assert(v(t).violations.includes("payment_method_claim"), t);
  }
  assertEquals(v("Pas de souci, prends ton temps 🙂").violations, []);
});

Deno.test("« tiens 📸 » sans photo jointe : annonce bloquée ; avec la photo réelle : autorisée", () => {
  assert(v("tiens 📸").violations.includes("photo_sent"));
  assertEquals(v("tiens 📸", { photoAttached: true }).violations, []);
});

Deno.test("textes de repli : chaleureux, sans relation inventée ni promesse de paiement, un emoji au plus", () => {
  for (const t of [...FALLBACKS.warm_boundary, ...FALLBACKS.payment_unknown]) {
    assertEquals(v(t).violations, [], t);
    assert((t.match(/\p{Extended_Pictographic}/gu) ?? []).length <= 1, t);
  }
});

Deno.test("prompt : règles de relation et de paiement présentes", () => {
  const core = Deno.readTextFileSync(new URL("./core.ts", import.meta.url));
  assert(core.includes("sans inventer de relation réelle"));
  assert(core.includes("N'utilise jamais la solitude ou l'attachement de la personne pour vendre"));
  assert(core.includes("N'affirme jamais qu'un moyen de paiement fonctionne"));
});
