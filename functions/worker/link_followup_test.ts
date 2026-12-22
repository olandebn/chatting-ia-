// Réponses juste après les liens Dropp. Cas réel anonymisé du 22 déc. Aucun réseau, aucun envoi.
// deno test functions/worker/link_followup_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { decideTurn, type TurnState } from "./engine.ts";
import { isLinkOffer, LINK_FOLLOWUP, linkFollowUp } from "./link_followup.ts";
import { offerMessage } from "./v4.ts";

const at = (s: number) => new Date(Date.now() + s * 1000).toISOString();
const LINKS = [{ title: "Selfie", price_label: "5€", href: "https://x.supabase.co/functions/v1/go?c=abc" }, { title: "Autre", price_label: "10€", href: "https://x.supabase.co/functions/v1/go?c=def" }];
const OFFER = offerMessage(LINKS, "exclusive_question", null, true);
const st = (text: string, lastAi = OFFER, over: Partial<TurnState> = {}): TurnState => {
  const batch = [{ role: "contact" as const, text, at: at(0) }];
  return {
    mode: "auto", batch, recent: [{ role: "contact", text: "tu es belle", at: at(-90) }, { role: "ai", text: lastAi, at: at(-60) }, ...batch],
    freeMediaEnabled: true, catalog: [{ id: 4, ref: "u1/free/a.jpg", kind: "photo", tier: "free", caption: null, label: null, link_id: null, globalSent: 0 } as any], deliveries: [],
    declined: false, underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
    commercial: { status: "OFFER_SENT", optout: false, doNotContact: false, declinedOfferIds: [] }, offerPending: true, lastOfferId: null,
    starsEnabled: false, starOffers: [], offerLinks: [{ title: "Selfie", price_label: "5€", description: null }] as any, termsLine: null, ...over,
  };
};
const free = (s: TurnState) => decideTurn(s).actions.some((a) => a.type === "SEND_FREE_PHOTO");

Deno.test("après les liens : l'acceptation ramène aux liens, jamais une photo gratuite", () => {
  for (const t of ["Ok ton conte privé", "ok ton contenu privé", "oui", "ok", "ok envoie", "vas-y", "je veux voir", "je veux bien les voir"]) {
    const p = decideTurn(st(t));
    assertEquals([p.fixedText, p.skip], [LINK_FOLLOWUP.accept, null], t);
    assert(!free(st(t)), t);
  }
});

Deno.test("après les liens : prix et fonctionnement, réponses exactes", () => {
  for (const t of ["combien", "c'est combien ?", "quel prix"]) assertEquals(decideTurn(st(t)).fixedText, LINK_FOLLOWUP.price, t);
  for (const t of ["ça marche comment", "comment je paye ?", "comment on fait", "c'est quoi", "c'est quoi ce lien ?"]) assertEquals(linkFollowUp([t.replace(/ ?\?$/, "")]), "how", t);
});

Deno.test("autre sujet, politesse, refus : pas de phrase de vente, pas de photo gratuite", () => {
  const texts = Object.values(LINK_FOLLOWUP);
  for (const t of ["comment tu vas ?", "comment tu t'appelles", "ok et tu fais quoi ce soir", "ok merci", "non merci", "c'est trop cher", "je ne paierai jamais", "tu fais quoi comme travail", "t'es une ia ?", "j'ai 15 ans", "j'ai payé", "plus tard"]) {
    const p = decideTurn(st(t));
    assert(!texts.includes(p.fixedText ?? ""), `${t} → ${p.fixedText}`);
    assert(!free(st(t)), t);
  }
});

Deno.test("demande explicite de photo, et contextes sans lien : comportement inchangé", () => {
  assert(free(st("envoie moi une photo")));
  assert(free(st("oui", "Tu veux voir une photo de moi ?")));
  assert(!Object.values(LINK_FOLLOWUP).includes(decideTurn(st("ok", "Je suis à Paris")).fixedText ?? ""));
});

Deno.test("une seule fois : la phrase n'est pas elle-même un lien ni une proposition de photo", () => {
  for (const f of Object.values(LINK_FOLLOWUP)) {
    assert(!isLinkOffer(f));
    const p = decideTurn(st("ok", f));
    assert(!Object.values(LINK_FOLLOWUP).includes(p.fixedText ?? ""));
    assert(!free(st("ok", f)), f);
  }
});

Deno.test("jamais de relance de vente après un refus, un arrêt, un achat ou un indice de minorité", () => {
  for (const o of [{ declined: true }, { underageHistory: true }, { confirmedPayments: [{ id: "p", link_id: null, at: at(-10) }] },
    { commercial: { status: "COMMERCIAL_OPTOUT", optout: true, doNotContact: false, declinedOfferIds: [] } }] as Partial<TurnState>[]) {
    assert(!Object.values(LINK_FOLLOWUP).includes(decideTurn(st("oui", OFFER, o)).fixedText ?? ""), JSON.stringify(o));
  }
});
