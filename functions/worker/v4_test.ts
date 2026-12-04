import { assert, assertEquals } from "jsr:@std/assert@1";
import { classifyAiError, classifyIntent, decideOffer, offerMessage, priceCents, qualityFix, similarity, type OfferContext } from "./v4.ts";

const intent = (t: string) => classifyIntent(t).intent;

Deno.test("intentions : demandes commerciales explicites", () => {
  assertEquals(intent("c'est combien tes photos privées ?"), "price_question");
  assertEquals(intent("Envoie moi le lien"), "purchase_intent");
  assertEquals(intent("je veux acheter"), "purchase_intent");
  assertEquals(intent("t'as un onlyfans ?"), "exclusive_question");
  assertEquals(intent("envoie moi une photo"), "photo_request");
  assertEquals(intent("tu fais des vidéos ?"), "video_request");
});
Deno.test("intentions : refus, objection, arrêt, paiement", () => {
  assertEquals(intent("non merci ça ira"), "offer_declined");
  assertEquals(intent("c'est trop cher"), "objection");
  assertEquals(intent("arrête de m'écrire"), "stop_request");
  assertEquals(intent("mon paiement est refusé"), "payment_problem");
  assertEquals(intent("j'ai payé"), "purchase_claimed");
  assertEquals(intent("c'est une arnaque"), "complaint");
});
Deno.test("intentions : en cas de doute, conversation normale", () => {
  assertEquals(intent("t'es trop belle"), "compliment");
  assertEquals(intent("mdr"), "humor");
  assertEquals(intent("ça va et toi ?"), "small_talk");
  assertEquals(classifyIntent("salut", { isFirstMessage: true }).intent, "first_contact");
  assert(classifyIntent("ça va").confidence < 0.75);
});

const links = [
  { id: 3, title: "Un peu plus intime", url: "https://dropp.fans/a/10", price_label: "10€", active: true },
  { id: 2, title: "Selfie miroir", url: "https://dropp.fans/a/5", price_label: "5€", active: true },
  { id: 9, title: "Lien externe", url: "https://evil.example/x", price_label: "5€", active: true },
  { id: 4, title: "Sans prix", url: "https://dropp.fans/a/x", price_label: "à voir", active: true },
];
const ctx = (over: Partial<OfferContext>): OfferContext => ({
  intent: classifyIntent("c'est combien ?"), mode: "auto", enabled: true, declined: false,
  underageSignal: false, lastOfferAt: null, links, now: Date.parse("2026-12-04T12:00:00Z"), ...over,
});

Deno.test("offre : question de prix → offre avec bons liens et bons prix, triés", () => {
  const d = decideOffer(ctx({}));
  assert(d.present);
  assertEquals(d.links.map((l) => l.id), [2, 3]); // pas de lien externe ni sans prix
});
Deno.test("offre : jamais sans demande, jamais après refus (sauf redemande explicite)", () => {
  assertEquals(decideOffer(ctx({ intent: classifyIntent("t'es belle") })).present, false);
  assertEquals(decideOffer(ctx({ declined: true })).present, false);
  assertEquals(decideOffer(ctx({ declined: true, intent: classifyIntent("envoie moi le lien") })).present, true);
});
Deno.test("offre : bloquée si mineur, mode observation, ou déjà présentée < 24 h", () => {
  assertEquals(decideOffer(ctx({ underageSignal: true })).present, false);
  assertEquals(decideOffer(ctx({ mode: "observation" })).present, false);
  assertEquals(decideOffer(ctx({ lastOfferAt: "2026-12-04T08:00:00Z" })).present, false);
  assertEquals(decideOffer(ctx({ lastOfferAt: "2026-12-02T08:00:00Z" })).present, true);
  assertEquals(decideOffer(ctx({ links: [] })).reason.startsWith("aucune offre"), true);
});
Deno.test("offre : message clair, prix exact, sans pression", () => {
  const m = offerMessage([{ title: "Selfie miroir", price_label: "5€", href: "https://dropp.fans/a/5" }], "price_question", null);
  assert(m.includes("5€") && m.includes("https://dropp.fans/a/5") && m.includes("Aucune obligation"));
  assert(!/maintenant ou jamais|derni[eè]re chance|vite/i.test(m));
  assertEquals(priceCents("10€"), 1000);
  assertEquals(priceCents("4,99 €"), 499);
  assertEquals(priceCents("gratuit"), null);
});

Deno.test("qualité : emojis limités, tournures robotiques retirées", () => {
  const r = qualityFix("Trop heureuse de te voir si enthousiaste 😍🔥 Moi ça va bien 😊😘 et toi ?", []);
  assertEquals(r.text, "Moi ça va bien 😊 et toi ?");
  assert(r.issues.includes("robotic_phrase") && r.issues.includes("emoji_excess"));
});
Deno.test("qualité : répétition et quasi-doublon bloqués", () => {
  const recent = ["Tu as bon goût, j'adore ça", "J'aime bien discuter avec toi ce soir"];
  const r = qualityFix("J'aime bien discuter avec toi ce soir", recent);
  assertEquals(r.text, null);
  assert(similarity("Coucou toi ça va", "coucou toi, ça va ?") > 0.8);
});
Deno.test("qualité : pas de question systématique, longueur bornée", () => {
  const recent = ["Et toi ?", "Tu fais quoi ?", "Ça va ?"];
  const r = qualityFix("Je suis rentrée tard. Tu fais quoi ce soir ?", recent);
  assertEquals(r.text, "Je suis rentrée tard.");
  const long = Array.from({ length: 20 }, (_, i) => `Phrase numéro ${i} assez longue.`).join(" ");
  const l = qualityFix(long, [], { maxChars: 120 });
  assert(l.text!.length <= 120 && l.issues.includes("too_long"));
});

Deno.test("erreurs IA : panne de crédit détectée (cause réelle des 203 échecs)", () => {
  assertEquals(classifyAiError("NoTrack 402 : No credit left on this account."), "no_credit");
  assertEquals(classifyAiError("OpenAI 429 : You have no credits remaining."), "no_credit");
  assertEquals(classifyAiError("NoTrack 429 : too many concurrent requests"), "rate_limited");
  assertEquals(classifyAiError("NoTrack : délai dépassé (40 s)"), "timeout");
  assertEquals(classifyAiError("NoTrack 403 : sexual content involving minors"), "content_refused");
});
