// Parcours de conversion : discussion → preview autorisée → offre réelle → achat ou arrêt, avec un budget IA à trois niveaux.
// Dépendances simulées : aucun réseau, aucun message Telegram réel, aucun appel NoTrack, aucune transaction Stars.
// deno test functions/worker/conversion_budget_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type ActionLog, type Deps, freeCaption, runTurn, type TurnState } from "./engine.ts";
import { type MediaItem, validateAction } from "./actions.ts";
import { classifyIntent } from "./v4.ts";
import { classifyNoPay } from "./nopay.ts";
import { BUDGET_CLOSINGS } from "./budget_closing.ts";
import { budgetDecision, budgetSuspensionLiftable, contactRankAllows, DEFAULT_PROFIT, engagementStillValid, interestCap, parseProfitSettings, type ProfitSettings, turnShowsEngagement } from "./profit.ts";

const T0 = Date.parse("2026-12-07T18:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const ON: ProfitSettings = { ...DEFAULT_PROFIT, mode: "on", maxCalls: 15, maxUsd: 0.03, interestFactor: 2, engagedFactor: 3, softOfferEnabled: true };

const FREE_A: MediaItem = { ref: "u1/preview-a.jpg", kind: "photo", tier: "free", caption: null };
const FREE_B: MediaItem = { ref: "u1/preview-b.jpg", kind: "photo", tier: "free", caption: "Petit aperçu 🤍" };
const PAID: MediaItem = { ref: "u1/pack-1.jpg", kind: "photo", tier: "paid", link_id: 2 };

type Mock = Deps & { sent: string[]; media: { ref: string; caption: string | null }[]; llmN: number; caps: (number | null)[]; logs: ActionLog[]; tracks: string[]; budget: string[]; suspended: string[]; reserved: Set<string>; offers: number };
function mock(opts: { llm?: string; offer?: { text: string; linkIds: number[] } | null } = {}): Mock {
  let mid = 100;
  const m: Mock = {
    replyId: 7, sent: [], media: [], llmN: 0, caps: [], logs: [], tracks: [], budget: [], suspended: [], reserved: new Set(), offers: 0,
    async llm(_g, o) { m.llmN++; m.caps.push(o?.contactCap ?? null); return opts.llm ?? "Ah oui, raconte-moi."; },
    async offer() { m.offers++; return opts.offer ?? null; },
    async sendText(t) { m.sent.push(t); return { message_id: ++mid }; },
    async sendMedia(_k, item, caption) { m.media.push({ ref: item.ref, caption }); return { message_id: ++mid }; },
    async reserve(op) { if (m.reserved.has(op)) return false; m.reserved.add(op); return true; },
    async log(e) { m.logs.push(e); },
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(k, d) { m.tracks.push(k === "ai_call_avoided" ? `${k}:${(d as any).reason}` : k); },
    async sleep() {},
    async recordRefusal() { return { cancelled: 2 }; },
    async setStatus() {},
    async suspendAI(r) { m.suspended.push(r.reason); return { cancelled: 2 }; },
    async suspendBudget(reason) { m.budget.push(reason); return { cancelled: 0 }; },
  };
  return m;
}

function state(text: string, over: Partial<TurnState> = {}): TurnState {
  const batch = [{ role: "contact" as const, text, at: at(0) }];
  return {
    mode: "auto", batch, recent: [{ role: "contact", text: "salut", at: at(-120) }, { role: "ai", text: "Coucou toi, ça va ?", at: at(-60) }, ...batch],
    freeMediaEnabled: true, catalog: [FREE_A, FREE_B, PAID], deliveries: [], declined: false, now: T0, random: () => 0,
    underageHistory: false, confirmedPayments: [], handoffOpen: false, maxEmojis: 1,
    commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] }, offerPending: false, lastOfferId: null, ...over,
  };
}
const sentFree = (ref: string, s: number) => ({ media_ref: ref, action: "SEND_FREE_PHOTO" as const, status: "sent" as const, at: at(s) });

// ---------- Preview ----------

Deno.test("preview : envoyée sur demande, légende fixe, aucun appel NoTrack", async () => {
  const m = mock();
  const r = await runTurn(m, state("tu m'envoies une photo ?"));
  assertEquals(r.outcome, "sent");
  assertEquals(m.media.length, 1);
  assertEquals(m.media[0].ref, FREE_A.ref);
  assertEquals(m.llmN, 0);
  assert(m.tracks.includes("ai_call_avoided:free_media_caption"), m.tracks.join(" "));
  // Légende du propriétaire quand elle existe ; sinon une courte phrase jamais répétée.
  assertEquals(freeCaption(FREE_B, []), "Petit aperçu 🤍");
  assert(freeCaption(FREE_A, ["Tiens, rien que pour toi 😘"]) !== "Tiens, rien que pour toi 😘");
});

Deno.test("preview : une seule fois par photo et par contact, puis l'offre réelle sans appel IA", async () => {
  const m = mock({ offer: { text: "Pack 5 photos : 9,90 €", linkIds: [2] } });
  // Les deux previews gratuites ont déjà été vues : aucune n'est renvoyée.
  const r = await runTurn(m, state("une autre photo stp", { deliveries: [sentFree(FREE_A.ref, -86400 * 2), sentFree(FREE_B.ref, -86400)] }));
  assertEquals(m.media, []);
  assertEquals(m.llmN, 0);
  assert(r.outcome === "sent" || r.outcome === "nothing");
});

Deno.test("preview : quota du jour respecté (une gratuite par jour)", async () => {
  const m = mock();
  await runTurn(m, state("encore une photo", { deliveries: [sentFree(FREE_A.ref, -600)] }));
  assertEquals(m.media, []);
  assertEquals(m.llmN, 0);
});

Deno.test("photo payante jamais offerte gratuitement", async () => {
  assert(validateAction({ type: "SEND_FREE_PHOTO", media: PAID, caption: null } as any, { underage: false, safetyHigh: false, paymentConfirmed: false, confirmedPaymentIds: [] } as any));
  const m = mock();
  await runTurn(m, state("envoie une photo", { catalog: [PAID] }));
  assertEquals(m.media, []);
  assert(!m.logs.some((l) => l.action === "SEND_FREE_PHOTO" && l.status === "executed"));
});

Deno.test("aucune preview après un refus d'offre, un refus commercial ou une demande d'arrêt", async () => {
  for (const over of [
    { declined: true },
    { commercial: { status: "COMMERCIAL_OPTOUT", optout: true, doNotContact: false, declinedOfferIds: [] } },
  ] as Partial<TurnState>[]) {
    const m = mock();
    await runTurn(m, state("envoie une photo", over));
    assertEquals(m.media, [], JSON.stringify(over));
  }
});

Deno.test("preview jamais annoncée sans confirmation Telegram : envoi incertain → aucune affirmation", async () => {
  const m = mock();
  m.sendMedia = async () => { throw Object.assign(new Error("connexion interrompue"), { definite: false, name: "TelegramSendError" }); };
  const r = await runTurn(m, state("tu m'envoies une photo ?"));
  assert(r.outcome !== "sent");
  assertEquals(m.sent, []);
});

// ---------- Refus et hésitation ----------

Deno.test("refus explicite d'acheter : « Pas payé », IA arrêtée, envois annulés, ni preview ni offre", async () => {
  const m = mock({ offer: { text: "Pack 5 photos : 9,90 €", linkIds: [2] } });
  const r = await runTurn(m, state("je ne veux pas payer", { offerPending: true }));
  assertEquals(r.outcome, "skipped");
  assertEquals(m.suspended.length, 1);
  assertEquals(m.llmN, 0);
  assertEquals(m.sent, []);
  assertEquals(m.media, []);
  assertEquals(m.offers, 0);
});

Deno.test("hésitation (« peut-être plus tard », « c'est cher ») : jamais classée « Pas payé »", async () => {
  for (const t of ["peut-être plus tard", "c'est cher", "pas maintenant", "je sais pas, je vais réfléchir"]) {
    assert(!classifyNoPay(t, { offerPending: true }).suspend, t);
    const m = mock();
    await runTurn(m, state(t, { offerPending: true }));
    assertEquals(m.suspended, [], t);
  }
});

// ---------- Budget progressif ----------

Deno.test("niveaux de budget : 15 / 30 / 45 appels, 0,03 / 0,06 / 0,09 $", () => {
  const l1 = budgetDecision(ON, { calls: 0, usd: 0, confirmedPurchase: false, interest: false });
  const l2 = budgetDecision(ON, { calls: 0, usd: 0, confirmedPurchase: false, interest: true });
  const l3 = budgetDecision(ON, { calls: 0, usd: 0, confirmedPurchase: false, interest: true, engaged: true });
  assertEquals([l1.level, l1.limitCalls, l1.limitUsd], [1, 15, 0.03]);
  assertEquals([l2.level, l2.limitCalls, l2.limitUsd], [2, 30, 0.06]);
  assertEquals([l3.level, l3.limitCalls, l3.limitUsd], [3, 45, 0.09]);
  // Réglage facultatif lu en base ; absent : 3. Jamais sous le niveau 2.
  assertEquals(parseProfitSettings({ contact_budget_mode: "on" }).engagedFactor, 3);
  assertEquals(parseProfitSettings({ contact_budget_mode: "on", contact_interest_factor: 4, contact_engaged_factor: 2 }).engagedFactor, 4);
});

Deno.test("bonus de 45 appels : seulement sur une vraie intention d'achat, jamais sur un compliment ou une réponse vague", () => {
  for (const t of ["je veux acheter le pack", "envoie moi le lien", "comment je peux payer", "le paiement ne passe pas"]) assert(turnShowsEngagement(classifyIntent(t).intent), t);
  for (const t of ["t'es magnifique", "trop bien 😍", "ok", "peut-être", "c'est combien ?", "t'as des photos exclusives ?", "j'ai payé"]) assert(!turnShowsEngagement(classifyIntent(t).intent), t);
});

Deno.test("intention d'achat réelle à 30 appels : la réponse part (plafond 45), pas de suspension", async () => {
  const budget = budgetDecision(ON, { calls: 30, usd: 0.05, confirmedPurchase: false, interest: true });
  assertEquals(budget.verdict, "suspend"); // niveau 2 atteint…
  const m = mock(); // … aucune offre ne peut partir (catalogue vide) : le modèle répond, plafonné au niveau 3
  await runTurn(m, state("je veux acheter le pack", { budget }));
  assertEquals(m.budget, []);
  assertEquals(m.llmN, 1);
  assertEquals(m.caps, [45]);
  assertEquals(interestCap(budget, false).cap, 30);
  assertEquals(interestCap(budget, true).cap, 45);
});

Deno.test("niveau 3 déjà acquis : une question de prix garde le plafond de 45 (jamais redescendu à 30)", async () => {
  const budget = budgetDecision(ON, { calls: 35, usd: 0.07, confirmedPurchase: false, interest: true, engaged: true });
  assertEquals(budget.verdict, "allow");
  const m = mock();
  await runTurn(m, state("c'est combien ?", { budget }));
  assertEquals(m.budget, []);
  assertEquals(m.caps, [45]);
});

Deno.test("commande abandonnée : niveau 3 plafonné, puis « À examiner » — jamais « Pas payé »", async () => {
  const budget = budgetDecision(ON, { calls: 45, usd: 0.08, confirmedPurchase: false, interest: true, engaged: true });
  assertEquals(budget.verdict, "suspend");
  const m = mock();
  const r = await runTurn(m, state("tu fais quoi ce soir", { budget }));
  // Un seul message de clôture fixe (aucun appel IA), puis « À examiner ».
  assertEquals(r.outcome, "sent");
  assertEquals(m.sent.length, 1);
  assert(BUDGET_CLOSINGS.includes(m.sent[0]), m.sent[0]);
  assertEquals(m.budget.length, 1);
  assert(m.budget[0].includes("achat engagé"), m.budget[0]);
  assertEquals(m.suspended, []); // pas de « Pas payé »
  assertEquals(m.llmN, 0);
});

Deno.test("paiement confirmé : aucune limite (livraison et support)", async () => {
  const budget = budgetDecision(ON, { calls: 200, usd: 1, confirmedPurchase: true, interest: true, engaged: true });
  assertEquals(budget.verdict, "allow");
  assertEquals(budget.enforce, false);
  const m = mock();
  await runTurn(m, state("je l'ai pas reçue", { budget, confirmedPayments: [{ id: "pay_1", link_id: 2, at: at(-300) }] }));
  assertEquals(m.budget, []);
  assertEquals(m.caps, [null]);
});

Deno.test("suspension budgétaire : contact ordinaire à 15 appels → « À examiner », aucun appel", async () => {
  const budget = budgetDecision(ON, { calls: 15, usd: 0.02, confirmedPurchase: false, interest: false });
  const m = mock();
  const r = await runTurn(m, state("et toi tu fais quoi", { budget }));
  assertEquals(r.outcome, "sent"); // clôture fixe, pas de réponse du modèle
  assertEquals(m.sent.length, 1);
  assert(BUDGET_CLOSINGS.includes(m.sent[0]), m.sent[0]);
  assertEquals(m.budget.length, 1);
  assertEquals(m.suspended, []);
  assertEquals(m.llmN, 0);
});

Deno.test("demande de prix au plafond : l'offre exacte part sans appel NoTrack", async () => {
  const budget = budgetDecision(ON, { calls: 15, usd: 0.03, confirmedPurchase: false, interest: false });
  const m = mock({ offer: { text: "Pack 5 photos : 9,90 €", linkIds: [2] } });
  const r = await runTurn(m, state("c'est combien le pack ?", { budget }));
  assertEquals(r.outcome, "sent");
  assertEquals(m.sent, ["Pack 5 photos : 9,90 €"]);
  assertEquals(m.llmN, 0);
  assertEquals(m.budget, []);
});

// ---------- Concurrence et doublons ----------

Deno.test("envois Telegram concurrents : la même preview ne part qu'une fois (identifiant d'opération)", async () => {
  const m = mock();
  const s = state("tu m'envoies une photo ?");
  const [a, b] = await Promise.all([runTurn(m, s), runTurn(m, s)]);
  assertEquals(m.media.length, 1);
  assert([a.outcome, b.outcome].includes("skipped"), `${a.outcome} / ${b.outcome}`);
});

Deno.test("appels simultanés à la limite : la réservation refuse l'appel au-delà du plafond", () => {
  assert(contactRankAllows(45, 45));
  assert(!contactRankAllows(46, 45));
  assert(!contactRankAllows(16, 15));
});

Deno.test("refus d'offre après un clic : plus de bonus de 45 ; nouvelle demande d'achat explicite ensuite : bonus rendu", () => {
  const click = "2026-12-07T10:00:00.000Z", decline = "2026-12-07T10:05:00.000Z", askAgain = "2026-12-07T11:00:00.000Z";
  assert(engagementStillValid(click, null));                // clic, aucun refus
  assert(!engagementStillValid(click, decline));            // clic puis « non merci »
  assert(engagementStillValid(askAgain, decline));          // « je veux acheter » après le refus
  assert(!engagementStillValid(null, null));                // aucun engagement
  // Sans engagement valable, le contact retombe au niveau de son intérêt (30) ou ordinaire (15), jamais 45.
  assertEquals(budgetDecision(ON, { calls: 0, usd: 0, confirmedPurchase: false, interest: true, engaged: engagementStillValid(click, decline) }).limitCalls, 30);
});

Deno.test("nouvelle intention d'achat explicite après un refus non définitif : offre possible et plafond 45 pour ce tour", async () => {
  // Refus d'une offre (pas « Pas payé ») : le contact a ensuite été remis au niveau 2 (30 appels, tous consommés).
  const budget = budgetDecision(ON, { calls: 30, usd: 0.05, confirmedPurchase: false, interest: true, engaged: false });
  const m = mock({ offer: { text: "Pack 5 photos : 9,90 €", linkIds: [2] } });
  const r = await runTurn(m, state("finalement je veux acheter le pack", { budget, declined: true, commercial: { status: "OFFER_DECLINED", optout: false, doNotContact: false, declinedOfferIds: [] } }));
  assertEquals(r.outcome, "sent");
  assertEquals(m.sent, ["Pack 5 photos : 9,90 €"]); // l'offre réelle, sans appel NoTrack
  assertEquals(m.llmN, 0);
  assertEquals(m.budget, []);
  assertEquals(m.suspended, []);
  // Sans offre possible (délai de 24 h, catalogue vide) : la réponse part au plafond de 45, jamais au-delà.
  const m2 = mock();
  await runTurn(m2, state("finalement je veux acheter le pack", { budget, declined: true }));
  assertEquals(m2.caps, [45]);
});

Deno.test("aucune réactivation automatique : seul un achat confirmé lève « À examiner » ; « Pas payé » et suspensions manuelles jamais", () => {
  assert(budgetSuspensionLiftable("budget", true));
  assert(!budgetSuspensionLiftable("budget", false));          // nouvelle intention d'achat sans paiement : reste « À examiner »
  assert(!budgetSuspensionLiftable("auto_refusal", true));      // « Pas payé »
  assert(!budgetSuspensionLiftable("owner", true));             // suspension manuelle
  assert(!budgetSuspensionLiftable("budget", true, true));      // « ne plus contacter »
});

Deno.test("réécritures : même plafond que le premier appel ; au plafond, aucune réécriture n'est faite", async () => {
  const budget = budgetDecision(ON, { calls: 10, usd: 0.01, confirmedPurchase: false, interest: false });
  // Le modèle répète mot pour mot un message récent : une réécriture est demandée, avec le même plafond (15).
  const recent = [{ role: "contact" as const, text: "salut", at: at(-200) }, { role: "ai" as const, text: "Moi je suis tranquille à la maison, je regarde une série.", at: at(-100) }];
  const answers = ["Moi je suis tranquille à la maison, je regarde une série.", "Une soirée calme, une série et un thé."];
  let i = 0;
  const m = mock();
  m.llm = async (_g, o) => { m.llmN++; m.caps.push(o?.contactCap ?? null); return answers[i++] ?? null; };
  const s = state("tu fais quoi ce soir", { budget });
  s.recent = [...recent, ...s.batch];
  await runTurn(m, s);
  assertEquals(m.caps, [15, 15]);
  // La réservation de la réécriture refuse au plafond : aucun appel facturé de plus, aucune réponse répétée envoyée.
  const m3 = mock();
  let n = 0;
  m3.llm = async (_g, o) => { n++; m3.caps.push(o?.contactCap ?? null); if (n === 2) throw new (await import("./profit.ts")).ContactBudgetReached("plafond"); return answers[0]; };
  const s3 = state("tu fais quoi ce soir", { budget });
  s3.recent = [...recent, ...s3.batch];
  await runTurn(m3, s3);
  assertEquals(n, 2);
  assert(!m3.sent.includes(answers[0]), "la réponse répétée ne part pas");
});
