// « Oui » après « j'ai aussi des photos exclusives » : demande commerciale → offre Stars exacte, sans appel IA.
// Cas réels anonymisés du 7–9 déc. Aucun réseau, aucun envoi réel.
// deno test functions/worker/exclusive_context_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { decideTurn, type TurnState } from "./engine.ts";
import type { Msg } from "./understand.ts";
import type { CommercialState } from "./commercial.ts";
import type { StarOffer } from "./stars.ts";
import type { MediaItem } from "./actions.ts";
import { asksForExclusive, mentionsExclusive } from "./exclusive_context.ts";

const T0 = Date.parse("2026-12-08T12:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const contact = (text: string, s = 0): Msg => ({ role: "contact", text, at: at(s) });
const ai = (text: string, s = -60): Msg => ({ role: "ai", text, at: at(s) });
const offer = (id: number, title: string, star_count: number, n: number): StarOffer => ({
  id, title, description: `${n} photo(s)`, star_count, delivery: "invoice_link", active: true, adult_only: false, required_media: n,
  media: Array.from({ length: n }, (_, i) => ({ id: id * 100 + i, ref: `u1/c/${id}-${i}.jpg`, kind: "photo" as const })),
});
const CATALOG = [offer(5, "Photo exclusive", 35, 1), offer(6, "Pack Découverte", 90, 3)];
const FREE: MediaItem[] = [{ id: 4, ref: "u1/free/a.jpg", kind: "photo", tier: "free", caption: null, label: null, link_id: null, globalSent: 0 } as MediaItem];
const ACTIVE: CommercialState = { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] };
const SOFT = "Au fait, j'ai aussi des photos exclusives si t'es curieux 🤭";

function state(reply: string, lastAi = SOFT, over: Partial<TurnState> = {}): TurnState {
  const batch = [contact(reply)];
  return {
    mode: "auto", batch, recent: [contact("t'es trop belle", -120), ai(lastAi), ...batch], freeMediaEnabled: true, catalog: FREE, deliveries: [],
    declined: false, now: T0, random: () => 0, underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
    commercial: ACTIVE, offerPending: false, lastOfferId: null, starsEnabled: true, starOffers: CATALOG, termsLine: null, ...over,
  };
}
const stars = (s: TurnState) => decideTurn(s).actions.find((a) => a.type === "PRESENT_STARS_OFFER") as { offer_id: number } | undefined;
const freePhoto = (s: TurnState) => decideTurn(s).actions.some((a) => a.type === "SEND_FREE_PHOTO");

Deno.test("après l'évocation des contenus exclusifs : oui / vas-y / je veux les voir / comment payer → offre Stars, pas de preview", () => {
  for (const r of ["oui", "Oui j'espère avoir des photos", "vas-y", "je veux les voir", "Pour payer", "comment je paye ?", "ok c'est combien"]) {
    const s = state(r);
    assert([5, 6].includes(stars(s)?.offer_id ?? 0), r); // offre exacte du catalogue (unité ou pack selon la demande)
    assert(!freePhoto(s), `preview gratuite envoyée pour « ${r} »`);
    const p = decideTurn(s);
    assert(["exclusive_question", "price_question", "purchase_intent"].includes(p.analysis.intent.intent), r);
    assert(!!p.starsOffer, r); // texte d'offre fixe : aucun appel NoTrack
  }
});

Deno.test("évocation ajoutée à la fin d'une réponse du modèle : même lecture", () => {
  assertEquals(stars(state("Pour payer", "Ah oui c'est pas loin de Paris ! Au fait, j'ai aussi des photos exclusives si t'es curieux 🤭"))?.offer_id, 5);
});

Deno.test("acceptation d'une preview GRATUITE : reste une photo gratuite, jamais un achat", () => {
  const s = state("oui vas-y", "Tu veux voir une photo de moi ? 😊");
  assertEquals(stars(s), undefined);
  assert(freePhoto(s));
});

Deno.test("refus, demande d'arrêt, refus commercial, offre en cours, doute d'âge : aucune offre", () => {
  for (const r of ["non merci", "pas maintenant", "bof pas intéressé", "je paye pas pour des photos"]) assertEquals(stars(state(r)), undefined, r);
  assertEquals(stars(state("oui", SOFT, { declined: true })), undefined);
  assertEquals(stars(state("oui", SOFT, { commercial: { ...ACTIVE, optout: true } })), undefined);
  assertEquals(stars(state("oui", SOFT, { commercial: { ...ACTIVE, doNotContact: true } })), undefined);
  assertEquals(stars(state("oui", SOFT, { offerPending: true })), undefined);
  assertEquals(stars(state("oui", SOFT, { underageHistory: true })), undefined);
});

Deno.test("sans évocation des contenus exclusifs, « oui » reste du bavardage", () => {
  assertEquals(stars(state("oui", "Tu as passé une bonne journée ?")), undefined);
  assertEquals(stars(state("oui", "[Offre Stars présentée] Photo exclusive — 35 ⭐")), undefined);
});

Deno.test("détection : textes d'évocation et réponses", () => {
  assert(mentionsExclusive(SOFT));
  assert(mentionsExclusive("Petit secret : j'ai aussi des vidéos exclusives, si ça te tente 🤭"));
  assert(!mentionsExclusive("C'est exclusivement pour toi que je réponds"));
  assert(asksForExclusive(["ok", "montre moi"]));
  assert(!asksForExclusive(["Je n'ai pas de carte bancaire"]));
  assert(!asksForExclusive(["non"]));
});

Deno.test("ventes Stars coupées : « oui » après l'évocation → lien Dropp (confiance suffisante pour planOffer), pas de preview", async () => {
  const { decideOffer } = await import("./v4.ts");
  for (const r of ["oui", "vas-y", "je veux les voir", "comment je paye ?"]) {
    const p = decideTurn(state(r, SOFT, { starsEnabled: false }));
    assert(p.wantsOffer && p.actions.some((a) => a.type === "PRESENT_OFFER"), r);
    assert(!p.actions.some((a) => a.type === "SEND_FREE_PHOTO"), r);
    // Même décision que planOffer avec un vrai lien Dropp : l'offre part (jamais « confiance insuffisante »).
    const d = decideOffer({ intent: p.analysis.intent, mode: "auto", enabled: true, declined: false, underageSignal: false, lastOfferAt: null,
      links: [{ id: 2, title: "Selfie", url: "https://dropp.fans/x", price_label: "5€", active: true }] as any });
    assertEquals([d.present, d.reason], [true, d.reason], `${r} : ${d.reason}`);
  }
});
