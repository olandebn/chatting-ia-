// Tests rentabilité (budget IA par contact, évocation unique des offres, refus) sur le moteur réel (runTurn).
// Dépendances simulées : aucun réseau, aucun message Telegram, aucun appel NoTrack.
// deno test functions/worker/profit_test.ts
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import { decideTurn, type Deps, runTurn, type TurnState } from "./engine.ts";
import { abortError } from "./send_state.ts";
import { budgetDecision, DEFAULT_PROFIT, mentionsPaidContent, parseProfitSettings, type ProfitSettings, qualifyCommercial, softOfferDue, SOFT_OFFER_GUIDANCE } from "./profit.ts";

type Calls = { sent: string[]; llm: number; guidance: string[][]; suspended: string[]; budget: string[]; refusals: string[]; tracks: string[]; statuses: string[]; offers: number };

function deps(opts: { abortOnSend?: boolean; llmText?: string; offerText?: string } = {}): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], llm: 0, guidance: [], suspended: [], budget: [], refusals: [], tracks: [], statuses: [], offers: 0 };
  const d: Deps = {
    replyId: 1,
    async llm(g) { calls.llm++; calls.guidance.push(g); return opts.llmText ?? "Haha je vois, et toi ta journée ?"; },
    async offer() { calls.offers++; return opts.offerText ? { text: opts.offerText, linkIds: [3] } : null; },
    async sendText(t) { if (opts.abortOnSend) throw abortError("IA suspendue pour ce contact : envoi bloqué"); calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { if (opts.abortOnSend) throw abortError("IA suspendue pour ce contact : envoi bloqué"); return { message_id: 200 }; },
    async reserve() { return true; },
    async log() {},
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(kind, detail) { calls.tracks.push(kind === "ai_call_avoided" ? `${kind}:${(detail as any).reason}` : kind); },
    async sleep() {},
    async recordRefusal(r) { calls.refusals.push(`${r.scope}:${r.kind}`); return { cancelled: 0 }; },
    async setStatus(ev) { calls.statuses.push(String(ev)); },
    async suspendAI(s) { calls.suspended.push(s.kind); return { cancelled: 1 }; },
    async suspendBudget(reason) { calls.budget.push(reason); return { cancelled: 1 }; },
  };
  return { d, calls };
}

function state(text: string, extra: Partial<TurnState> = {}): TurnState {
  const at = new Date().toISOString();
  return {
    mode: "auto", batch: [{ role: "contact", text, at }],
    recent: [{ role: "contact", text: "salut", at }, { role: "ai", text: "Coucou !", at }, { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 2, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null, ...extra,
  };
}

const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", softOfferEnabled: true };
const over = budgetDecision(ON, { calls: 15, usd: 0.009, confirmedPurchase: false, interest: false });
const overSim = budgetDecision({ ...ON, mode: "simulate" }, { calls: 15, usd: 0.009, confirmedPurchase: false, interest: false });

Deno.test("refus explicite (6 formulations) : IA suspendue « Pas payé », aucun appel IA, aucun envoi", async () => {
  for (const t of ["Je paie pas", "J'ai pas envie d'acheter", "Je veux rien payer", "Je suis là juste pour parler", "C'est gratuit ou rien", "Je n'achèterai pas"]) {
    const { d, calls } = deps();
    const r = await runTurn(d, state(t));
    assertEquals(r.outcome, "skipped", t);
    assertEquals(calls.suspended.length, 1, t);
    assertEquals([calls.llm, calls.sent.length, calls.budget.length], [0, 0, 0], t);
    assertEquals(r.plan.qualification, "refusal", t);
  }
});

Deno.test("simple hésitation et difficulté de paiement : aucune suspension, la discussion continue", async () => {
  for (const [t, q] of [["Pas maintenant, je sais pas trop", "hesitant"], ["j'ai pas les moyens en ce moment", "payment_difficulty"], ["je paierai demain", "interested"]]) {
    const { d, calls } = deps();
    const r = await runTurn(d, state(t));
    assertEquals(calls.suspended.length, 0, t);
    assertEquals(r.plan.qualification, q, t);
    assertEquals(calls.sent.length, 1, t);
  }
});

Deno.test("question sur les tarifs : offre exacte sans appel IA, même budget épuisé", async () => {
  const { d, calls } = deps({ offerText: "• Pack photos — 9 €\nhttps://exemple.test/p" });
  const r = await runTurn(d, state("c'est combien tes photos ?", { budget: over }));
  assertEquals(r.plan.qualification, "price_question");
  assertEquals(calls.offers, 1);
  assertEquals([calls.llm, calls.budget.length], [0, 0]);
  assertEquals(calls.sent[0], "• Pack photos — 9 €\nhttps://exemple.test/p");
});

Deno.test("contact intéressé : jamais suspendu pour budget, la réponse part", async () => {
  const { d, calls } = deps();
  const r = await runTurn(d, state("je veux bien prendre le pack", { budget: over }));
  assertEquals(r.plan.qualification, "interested");
  assertEquals(calls.budget.length, 0);
  assert(calls.sent.length === 1 || calls.offers === 1);
  // Limite élargie quand l'intérêt est déjà enregistré (statut INTERESTED / OFFER_SENT)
  assertEquals(budgetDecision(ON, { calls: 15, usd: 0.009, confirmedPurchase: false, interest: true }).verdict, "allow");
  assertEquals(budgetDecision(ON, { calls: 30, usd: 0.02, confirmedPurchase: false, interest: true }).verdict, "suspend");
});

Deno.test("contact sans intention commerciale : évocation unique, sans prix ni lien, puis plus jamais", async () => {
  const links = [{ title: "Selfie privé", price_label: "5€" }];
  // Le modèle en parle déjà : rien n'est ajouté (pas de doublon).
  const { d, calls } = deps({ llmText: "Ah trop bien 😊 Au fait, j'ai aussi des contenus exclusifs si t'es curieux." });
  const r = await runTurn(d, state("je rentre du taf, grosse journée", { softOffer: true, offerLinks: links }));
  assertEquals(r.plan.qualification, "neutral");
  assert(r.plan.softOffer);
  assertEquals(calls.sent, ["Ah trop bien 😊 Au fait, j'ai aussi des contenus exclusifs si t'es curieux."]);
  assert(calls.tracks.includes("soft_offer_attempt"));
  // Le modèle n'en parle pas (cas réel : 0 évocation sur 15 en production) : la phrase fixe est ajoutée, sans prix ni lien.
  const { d: d1, calls: c1 } = deps({ llmText: "Ah courage 😊 Tu fais quoi ce soir ?" });
  await runTurn(d1, state("je rentre du taf, grosse journée", { softOffer: true, offerLinks: links }));
  assertEquals(c1.llm, 1);
  assert(/photos exclusives/.test(c1.sent[0]) && !/\d\s?€|https?:/.test(c1.sent[0]), c1.sent[0]);
  assert(!c1.guidance[0].includes(SOFT_OFFER_GUIDANCE)); // plus de consigne que le modèle ignorait
  // Sans autorisation (déjà faite, réglage coupé…) : rien n'est ajouté.
  const { d: d2, calls: c2 } = deps({ llmText: "Ah courage 😊 Tu fais quoi ce soir ?" });
  await runTurn(d2, state("je rentre du taf, grosse journée", { softOffer: false, offerLinks: links }));
  assertEquals(c2.sent, ["Ah courage 😊 Tu fais quoi ce soir ?"]);
  // Règle d'éligibilité : seuil de messages, une seule fois, jamais si une offre a déjà été présentée.
  const base = { contactMessages: 6, offersPresented: 0, softOfferDone: false, status: "ACTIVE", optout: false, declined: false, underage: false, purchased: false, offersAvailable: true };
  assert(softOfferDue(ON, base));
  assert(!softOfferDue(ON, { ...base, contactMessages: 5 }));
  assert(!softOfferDue(ON, { ...base, softOfferDone: true }));
  assert(!softOfferDue(ON, { ...base, offersPresented: 1 }));
  assert(!softOfferDue(ON, { ...base, offersAvailable: false }));
  assert(!softOfferDue({ ...ON, softOfferEnabled: false }, base));
  assert(mentionsPaidContent("j'ai aussi des contenus exclusifs"));
  assert(!mentionsPaidContent("et toi ta journée ?"));
});

Deno.test("budget dépassé : IA suspendue « À examiner », aucun appel IA, une seule clôture fixe, catégorie inchangée", async () => {
  const { d, calls } = deps();
  const r = await runTurn(d, state("mdr ouais, et toi ta journée", { budget: over }));
  assertEquals(r.outcome, "sent"); // un message de clôture fixe, puis silence
  assertEquals(calls.budget.length, 1);
  assertEquals([calls.llm, calls.sent.length, calls.suspended.length, calls.refusals.length, calls.statuses.length], [0, 1, 0, 0, 0]);
  assert(r.reason?.includes("À examiner"));
  assert(calls.tracks.includes("ai_call_avoided:budget_suspended"));
  // Simulation : rien ne change pour le contact, l'événement est seulement journalisé.
  const { d: d2, calls: c2 } = deps();
  await runTurn(d2, state("mdr ouais, et toi ta journée", { budget: overSim }));
  assertEquals([c2.budget.length, c2.llm, c2.sent.length], [0, 1, 1]);
  assert(c2.tracks.includes("budget_would_suspend"));
  // Mode off : aucune décision ; limite en dollars seule.
  assertEquals(budgetDecision({ ...ON, mode: "off" }, { calls: 999, usd: 9, confirmedPurchase: false, interest: false }).verdict, "allow");
  assertEquals(budgetDecision({ ...ON, maxCalls: null }, { calls: 999, usd: 0.03, confirmedPurchase: false, interest: false }).verdict, "suspend");
  assertEquals(budgetDecision({ ...ON, maxCalls: null }, { calls: 999, usd: null, confirmedPurchase: false, interest: false }).verdict, "allow"); // aucun tarif : aucun coût supposé
});

Deno.test("réponse sans modèle (sécurité, refus) : jamais bloquée par le budget", async () => {
  const { d, calls } = deps();
  const r = await runTurn(d, state("j'ai envie de mourir", { budget: over }));
  assertEquals(calls.budget.length, 0);
  assertEquals(calls.sent.length, 1);
  assertEquals(r.plan.context, "distress");
});

Deno.test("achat confirmé : aucune limite de budget, aucune évocation commerciale", async () => {
  assertEquals(budgetDecision(ON, { calls: 500, usd: 1, confirmedPurchase: true, interest: false }).verdict, "allow");
  const base = { contactMessages: 20, offersPresented: 0, softOfferDone: false, status: "ACTIVE", optout: false, declined: false, underage: false, purchased: true, offersAvailable: true };
  assert(!softOfferDue(ON, base));
  const p = decideTurn(state("coucou ça va ?", { softOffer: true, confirmedPayments: [{ id: "pay_1", link_id: null, at: new Date().toISOString() }] }));
  assert(!p.softOffer);
  assertEquals(qualifyCommercial("coucou", { intent: "greeting", status: "CUSTOMER", offerPending: false, confirmedPurchase: true, doNotContact: false }), "customer");
});

Deno.test("intervention humaine en cours : l'IA se tait, ni appel IA ni suspension", async () => {
  const { d, calls } = deps();
  const r = await runTurn(d, state("t'es là ?", { handoffOpen: true, budget: over, softOffer: true }));
  assertEquals(r.outcome, "skipped");
  assertEquals([calls.llm, calls.sent.length, calls.budget.length], [0, 0, 0]);
});

Deno.test("suspension pendant l'envoi : rien ne part, pas d'évocation comptée", async () => {
  const { d, calls } = deps({ abortOnSend: true });
  await assertRejects(() => runTurn(d, state("je rentre du taf", { softOffer: true })), Error, "IA suspendue");
  assertEquals(calls.sent.length, 0);
  assert(!calls.tracks.includes("soft_offer_attempt"));
});

Deno.test("suspension puis réactivation : nouveau budget, la réactivation ne vient jamais du contact", () => {
  // Avant réactivation : 15 appels comptés → « À examiner ».
  assertEquals(budgetDecision(ON, { calls: 15, usd: 0.009, confirmedPurchase: false, interest: false }).verdict, "suspend");
  // Après réactivation par le propriétaire, seuls les appels postérieurs comptent (ai_budget_reset_at).
  assertEquals(budgetDecision(ON, { calls: 0, usd: 0, confirmedPurchase: false, interest: false }).verdict, "allow");
  assertEquals(budgetDecision(ON, { calls: 14, usd: 0.0085, confirmedPurchase: false, interest: false }).verdict, "allow");
  // Réglages : mode inconnu = off ; valeurs absentes = défauts.
  assertEquals(parseProfitSettings({ contact_budget_mode: "bizarre" }).mode, "off");
  assertEquals(parseProfitSettings({ contact_budget_mode: "on", contact_max_calls: 20, contact_max_usd: null }).maxUsd, null);
  assertEquals(parseProfitSettings(null).maxCalls, 15);
});

Deno.test("aucune sollicitation après un refus, une demande d'arrêt ou un indice de minorité", () => {
  const refused = state("je rentre du taf, grosse journée", { softOffer: true, commercial: { status: "COMMERCIAL_OPTOUT", optout: true, doNotContact: false, declinedOfferIds: [] } });
  assert(!decideTurn(refused).softOffer);
  const declined = state("je rentre du taf, grosse journée", { softOffer: true, declined: true });
  assert(!decideTurn(declined).softOffer);
  const dnc = state("je rentre du taf, grosse journée", { softOffer: true, commercial: { status: "DO_NOT_CONTACT", optout: true, doNotContact: true, declinedOfferIds: [] } });
  const p = decideTurn(dnc);
  assert(!p.softOffer && !p.wantsOffer);
  const minor = state("je rentre du lycée, grosse journée", { softOffer: true, underageHistory: true });
  assert(!decideTurn(minor).softOffer);
  const base = { contactMessages: 20, offersPresented: 0, softOfferDone: false, status: "NOT_PAID", optout: true, declined: false, underage: false, purchased: false, offersAvailable: true };
  assert(!softOfferDue(ON, base));
  assert(!softOfferDue(ON, { ...base, status: "OFFER_DECLINED", optout: false, declined: true }));
  // Demande d'arrêt : enregistrée comme telle, jamais confondue avec « Pas payé ».
  assertEquals(qualifyCommercial("arrête de m'écrire", { intent: "stop_request", status: "ACTIVE", offerPending: false, confirmedPurchase: false, doNotContact: false }), "do_not_contact");
});
