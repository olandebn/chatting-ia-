// Audit NoTrack de décembre (conversations réelles, anonymisées) : appels évitables, plafond « intérêt exprimé »,
// fausses questions de prix, évocation des offres jamais faite, excuses d'envoi.
// Dépendances simulées : aucun réseau, aucun message Telegram, aucun appel NoTrack.
// deno test functions/worker/notrack_audit_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type Deps, runTurn, type TurnState } from "./engine.ts";
import { validateClaims } from "./actions.ts";
import { classifyIntent } from "./v4.ts";
import { appendSoftOffer, budgetDecision, DEFAULT_PROFIT, interestCap, type ProfitSettings, softOfferLine } from "./profit.ts";
import { isReactionOnly, reactionNeedsNoReply } from "./reaction.ts";

type Calls = { sent: string[]; llm: number; caps: (number | null)[]; budget: string[]; offers: number; tracks: string[] };

function deps(opts: { llmText?: string; offerText?: string | null } = {}): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], llm: 0, caps: [], budget: [], offers: 0, tracks: [] };
  const d: Deps = {
    replyId: 1,
    async llm(_g, o) { calls.caps.push(o?.contactCap ?? null); calls.llm++; return opts.llmText ?? "Ah oui ? Raconte-moi."; },
    async offer() { calls.offers++; return opts.offerText ? { text: opts.offerText, linkIds: [3] } : null; },
    async sendText(t) { calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { return { message_id: 200 }; },
    async reserve() { return true; },
    async log() {},
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(kind, detail) { calls.tracks.push(kind === "ai_call_avoided" ? `${kind}:${(detail as any).reason}` : kind); },
    async sleep() {},
    async recordRefusal() { return { cancelled: 0 }; },
    async setStatus() {},
    async suspendAI() { return { cancelled: 0 }; },
    async suspendBudget(reason) { calls.budget.push(reason); return { cancelled: 0 }; },
  };
  return { d, calls };
}

/** Lot reçu `text`, après une réponse d'Elyna `lastAi` (ou d'un autre rôle). */
function state(text: string, lastAi: string, extra: Partial<TurnState> = {}, lastRole = "ai"): TurnState {
  const at = new Date().toISOString();
  return {
    mode: "auto", batch: [{ role: "contact", text, at }],
    recent: [{ role: "contact", text: "salut", at }, { role: lastRole as any, text: lastAi, at }, { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 1, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null, ...extra,
  };
}

const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", maxCalls: 15, maxUsd: 0.03, interestFactor: 2, softOfferEnabled: true };

Deno.test("réactions seules : reconnues, y compris en combinaison ; les vrais messages ne le sont pas", () => {
  for (const t of ["🥰", "😍😘😘😘", "💋❤️", "Merci", "Cool", "Oui", "ok merci", "D'accord avec plaisir", "D'accord 😘💋", "Avec plaisir", "Merci sa fait plaisir", "mdr", "hihi", "ahhh", "Merci bb", "ok ma belle", "Ah ok", "bisous"]) {
    assert(isReactionOnly(t), t);
  }
  for (const t of ["A tantôt si tu es en ligne bisous 😘💋", "Merci tes adorable", "Et toi ?", "non", "c'est combien", "Tu fais quoi ce soir", "Je suis à la maison 🏠", "oui dis moi tout", "Paris", "[photo]", ""]) {
    assert(!isReactionOnly(t), t);
  }
});

Deno.test("boucle d'au revoir réelle : « Avec plaisir » après « À bientôt alors 😘 » → aucune réponse, aucun appel NoTrack", async () => {
  for (const [msg, last] of [["D'accord avec plaisir", "Moi aussi ! 🥰 À très vite alors."], ["Avec plaisir", "À tout de suite alors 🥰"], ["D'accord 😘💋", "A tout à l'heure alors 😘"], ["💋❤️", "coucou 😘"]]) {
    const { d, calls } = deps();
    const r = await runTurn(d, state(msg, last));
    assertEquals(r.outcome, "skipped", msg);
    assertEquals([calls.llm, calls.sent.length], [0, 0], msg);
    assert(calls.tracks.includes("ai_call_avoided:reaction_only"), msg);
  }
});

Deno.test("une réaction qui répond à une question, à une photo, à une offre ou au premier message reçoit une réponse", async () => {
  // « oui » répond à « ça te plaît ? » (cas réel après une photo gratuite) : réponse du modèle.
  const q = deps(); await runTurn(q.d, state("oui", "alors ? ça te plaît ? 🤭")); assertEquals(q.calls.llm, 1);
  // Juste après une vraie photo : « 😍 » est une réaction à la photo, moment clé de la conversation.
  const p = deps(); await runTurn(p.d, state("😍", "[Photo envoyée] tiens, regarde ça")); assertEquals(p.calls.llm, 1);
  // Offre en attente : jamais de silence.
  const o = deps(); await runTurn(o.d, state("ok", "Voici mes contenus privés", { offerPending: true })); assert(!o.calls.tracks.includes("ai_call_avoided:reaction_only"));
  // Message du propriétaire en dernier : l'IA ne décide pas de se taire à sa place.
  const w = deps(); await runTurn(w.d, state("merci", "Je t'ai répondu", {}, "owner")); assertEquals(w.calls.llm, 1);
  // Premier contact : « 🥰 » seul reçoit un bonjour.
  const { d, calls } = deps();
  const at = new Date().toISOString();
  await runTurn(d, { ...state("🥰", ""), recent: [{ role: "contact", text: "🥰", at }] });
  assertEquals(calls.llm, 1);
});

Deno.test("évocation des contenus payants : déterministe, sans appel IA quand le message n'est qu'une réaction", async () => {
  const links = [{ title: "Selfie privé", price_label: "5€" }];
  const { d, calls } = deps();
  const r = await runTurn(d, state("🥰", "Tu es mignon 😘", { softOffer: true, offerLinks: links }));
  assertEquals(calls.llm, 0);
  assertEquals(calls.sent.length, 1);
  assert(/photos exclusives/.test(calls.sent[0]) && !/\d\s?€|https?:/.test(calls.sent[0]), calls.sent[0]);
  assert(r.plan.softOffer && calls.tracks.includes("soft_offer_attempt"));
  // Rien à vendre : pas d'évocation, simple silence.
  const { d: d2, calls: c2 } = deps();
  await runTurn(d2, state("🥰", "Tu es mignon 😘", { softOffer: true }));
  assertEquals([c2.llm, c2.sent.length], [0, 0]);
  // Emojis : la phrase ajoutée n'en ajoute pas au-delà de la limite.
  assertEquals(appendSoftOffer("Ah courage 😊", "Au fait, j'ai aussi des photos exclusives si t'es curieux 🤭", 1), "Ah courage 😊 Au fait, j'ai aussi des photos exclusives si t'es curieux");
  assertEquals(appendSoftOffer("Ah courage", "Au fait, j'ai aussi des photos exclusives si t'es curieux 🤭", 1), "Ah courage. Au fait, j'ai aussi des photos exclusives si t'es curieux 🤭");
  assertEquals(softOfferLine([]), null);
  assert(/vidéos/.test(softOfferLine(["photo", "video"])!));
  // Variante déjà utilisée : une autre est choisie.
  assert(softOfferLine(["photo"], ["Au fait, j'ai aussi des photos exclusives si t'es curieux 🤭"])!.startsWith("Si un jour"));
});

Deno.test("« combien » sans objet de prix n'est pas une question de prix (cas réel : offre envoyée à « vous êtes combien »)", () => {
  for (const t of ["OK vous êtes combien", "vous êtes combien dans ta famille", "combien de temps tu restes", "t'as combien d'enfants", "combien de fois tu vas à Paris", "on est combien à te parler ?",
    "Ça fait combien de mois que tu fais ça", "tu peux tenir combien de minutes", "Tu as combien frère et sœur ?", "Tu as combien de âge", "c'est combien de temps le trajet"]) {
    assert(classifyIntent(t).intent !== "price_question", t);
  }
  for (const t of ["c'est combien", "combien ?", "salut\ncombien ?", "Combien la photo", "combien pour 3 photos", "combien tu prends", "ça coûte combien", "quel est le prix", "tes tarifs ?", "combien ça fait", "pour combien je peux voir plus", "combien en stars", "Combien", "ça fait combien ?", "c'est combien d'euros"]) {
    assertEquals(classifyIntent(t).intent, "price_question", t);
  }
});

Deno.test("intérêt exprimé sans offre possible : plafonné à 30, plus d'appels illimités", async () => {
  // Contact « Intéressé » à 30 appels qui redemande le prix dans les 24 h (aucune offre ne peut repartir) : suspension.
  const at30 = budgetDecision(ON, { calls: 30, usd: 0.018, confirmedPurchase: false, interest: true });
  assertEquals(interestCap(at30), { cap: 30, exceeded: true });
  const { d, calls } = deps({ offerText: null });
  const r = await runTurn(d, state("c'est combien ?", "Haha t'es direct toi", { budget: at30, commercial: { status: "INTERESTED", optout: false, doNotContact: false, declinedOfferIds: [] } }));
  assertEquals(r.outcome, "skipped");
  assertEquals([calls.llm, calls.budget.length], [0, 1]);
  assert(calls.budget[0].includes("limite 30, intérêt exprimé"));
  // Sous la limite : la réponse part, avec le plafond 30 transmis à la réservation (avant : aucun plafond).
  const at20 = budgetDecision(ON, { calls: 20, usd: 0.012, confirmedPurchase: false, interest: false });
  const { d: d2, calls: c2 } = deps({ offerText: null });
  await runTurn(d2, state("c'est combien ?", "Haha t'es direct toi", { budget: at20 }));
  assertEquals(c2.caps, [30]);
  // Une offre réelle part toujours, même au-delà : sans appel IA.
  const { d: d3, calls: c3 } = deps({ offerText: "• Selfie privé — 5€\nhttps://exemple.test/p" });
  await runTurn(d3, state("c'est combien ?", "Haha t'es direct toi", { budget: at30 }));
  assertEquals([c3.llm, c3.budget.length, c3.sent.length], [0, 0, 1]);
  // Après un achat : jamais de plafond.
  assertEquals(interestCap(budgetDecision(ON, { calls: 99, usd: 1, confirmedPurchase: true, interest: true })), { cap: null, exceeded: false });
});

Deno.test("excuses d'envoi réelles bloquées, phrases ordinaires intactes", () => {
  const ctx: any = { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false, photoContext: false, receiptConfirmed: false, realMediaSent: false, callContext: false, voiceContext: false, sellable: { kinds: ["photo"], prices: [] } };
  assert(validateClaims("Je suis là, juste en train de finaliser l'envoi 🤭", ctx).violations.includes("prep_promise"));
  assert(validateClaims("Je ne mens pas, je suis juste un peu lente à cliquer 😊", ctx).violations.includes("network_issue"));
  assert(validateClaims("Désolée, ça met du temps à partir", ctx).violations.includes("network_issue"));
  for (const t of ["Je suis un peu lente à répondre le matin 😅", "Ça prend du temps à cuire mais c'est trop bon", "Je finalise mon dossier pour la fac", "Je suis là 😘"]) {
    assertEquals(validateClaims(t, ctx).violations, [], t);
  }
});

Deno.test("réaction après un message sans question : règle pure", () => {
  assert(reactionNeedsNoReply(["Avec plaisir"], { role: "ai", text: "À bientôt alors 😘" }));
  assert(!reactionNeedsNoReply(["Avec plaisir"], { role: "ai", text: "On se reparle demain ?" }));
  assert(!reactionNeedsNoReply(["Avec plaisir", "Tu fais quoi ce week-end"], { role: "ai", text: "À bientôt alors 😘" }));
  assert(!reactionNeedsNoReply(["🥰"], { role: "ai", text: "[Photo envoyée] pour toi" }));
  assert(!reactionNeedsNoReply(["🥰"], undefined));
  assert(!reactionNeedsNoReply(["ok"], { role: "ai", text: "Voilà mes offres" }, { offerPending: true }));
});
