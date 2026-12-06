// Anomalies relevées juste après l'activation du budget par contact (textes de l'IA anonymisés, sans données du contact).
// deno test functions/worker/activation_anomalies_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { validateClaims } from "./actions.ts";
import { decideTurn, type TurnState } from "./engine.ts";
import { SOFT_OFFER_MAX_ATTEMPTS, softOfferSpent } from "./profit.ts";

const BASE = { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false };
const v = (t: string, extra = {}) => validateClaims(t, { ...BASE, ...extra });

Deno.test("annonce de photo bloquée : le teaser « bonus / cadeau / surprise pour toi » qui l'accompagnait est retiré aussi", () => {
  for (const t of [
    "mdr 😂 t'as vu ton profil ? bon allez, je t'envoie une photo. c'est un petit bonus spécial pour toi",
    "Je t'envoie une photo tout de suite 😘 Une petite surprise rien que pour toi.",
    "Tiens, voilà ta photo 😘 Ton petit cadeau du soir.",
  ]) {
    const r = v(t);
    assert(r.violations.length > 0, t);
    assert(!/bonus|cadeau|surprise/i.test(r.text), `${t} → ${r.text}`);
  }
  // Rien d'autre que le teaser n'est retiré.
  assertEquals(v("mdr 😂 t'as vu ton profil ? Je t'envoie une photo. C'est un petit bonus pour toi").text, "mdr 😂 t'as vu ton profil ?");
});

Deno.test("teaser sans annonce de média bloquée, ou avec un vrai média joint : inchangé", () => {
  for (const t of ["Ton message est un vrai cadeau pour moi 🥰", "Quelle bonne surprise de te lire !", "C'est un petit bonus de te parler ce soir 😊"]) {
    assertEquals(v(t), { text: t, violations: [] }, t);
  }
  const real = v("Voilà ta photo 😘 Un petit bonus rien que pour toi.", { photoAttached: true });
  assertEquals(real.violations, []);
  assert(/bonus/.test(real.text));
});

const at = new Date().toISOString();
const st = (text: string, extra: Partial<TurnState> = {}): TurnState => ({
  mode: "auto", batch: [{ role: "contact", text, at }], recent: [{ role: "contact", text: "salut", at }, { role: "ai", text: "Coucou !", at }, { role: "contact", text, at }],
  freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
  handoffOpen: false, maxEmojis: 2, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
  offerPending: false, lastOfferId: null, softOffer: true, ...extra,
});

Deno.test("évocation commerciale : jamais pendant une demande de photo, de vidéo ou de vocal", () => {
  for (const t of ["envoie moi une photo de tes pieds", "tu m'envoies une vidéo ?", "fais moi un vocal", "une photo stp"]) {
    assertEquals(decideTurn(st(t)).softOffer, false, t);
  }
  for (const t of ["tu fais quoi ce week-end ?", "t'es trop drôle 😂", "t'es vraiment jolie"]) {
    assertEquals(decideTurn(st(t)).softOffer, true, t);
  }
});

Deno.test("évocation commerciale : épuisée une fois faite, ou après 3 tentatives sans mention", () => {
  assertEquals(SOFT_OFFER_MAX_ATTEMPTS, 3);
  assertEquals(softOfferSpent([]), false);
  assertEquals(softOfferSpent([{ detail: { mentioned: false } }]), false); // cas réel : tentative sans mention
  assertEquals(softOfferSpent([{ detail: { mentioned: false } }, { detail: null }]), false);
  assertEquals(softOfferSpent([{ detail: { mentioned: true } }]), true);
  assertEquals(softOfferSpent([{ detail: { mentioned: false } }, { detail: { mentioned: false } }, { detail: { mentioned: false } }]), true);
});
