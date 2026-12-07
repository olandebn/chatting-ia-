// Boucles de politesse (conversation réelle de décembre, anonymisée) : 15 appels NoTrack en quelques minutes pour
// « merci » / « avec plaisir » / « à tout à l'heure », puis contact « À examiner ».
// Dépendances simulées : aucun réseau, aucun message Telegram, aucun appel NoTrack.
// deno test functions/worker/closing_loop_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type Deps, runTurn, type TurnState } from "./engine.ts";
import { isClosingText, isCourtesyOnly, reactionNeedsNoReply, stripUnpromptedClosing, trimSystematicQuestion } from "./reaction.ts";

type Calls = { sent: string[]; llm: number; offers: number; tracks: string[] };

function deps(opts: { llmText?: string; offerText?: string | null } = {}): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], llm: 0, offers: 0, tracks: [] };
  const d: Deps = {
    replyId: 1,
    async llm() { calls.llm++; return opts.llmText ?? "Ah oui, raconte-moi."; },
    async offer() { calls.offers++; return opts.offerText ? { text: opts.offerText, linkIds: [3] } : null; },
    async sendText(t) { calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { return { message_id: 200 }; },
    async reserve() { return true; },
    async log() {},
    async newContactMessagesSince() { return 0; },
    async handoff() {},
    async markDeclined() {},
    async track(kind, detail) {
      const dd = detail as any;
      calls.tracks.push(kind === "ai_call_avoided" ? `${kind}:${dd.reason}` : kind === "quality_fix" ? `${kind}:${(dd.issues ?? []).join(",")}` : kind);
    },
    async sleep() {},
    async recordRefusal() { return { cancelled: 0 }; },
    async setStatus() {},
    async suspendAI() { return { cancelled: 0 }; },
    async suspendBudget() { return { cancelled: 0 }; },
  };
  return { d, calls };
}

/** Lot `text` reçu après l'historique `history` ([rôle, texte], du plus ancien au plus récent). */
function state(text: string, history: [string, string][], extra: Partial<TurnState> = {}): TurnState {
  const at = new Date().toISOString();
  return {
    mode: "auto", batch: [{ role: "contact", text, at }],
    recent: [...history.map(([role, t]) => ({ role: role as any, text: t, at })), { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 1, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null, ...extra,
  };
}
const after = (ai: string): [string, string][] => [["contact", "salut"], ["ai", ai]];

Deno.test("boucle réelle rejouée : 10 messages du contact → 2 appels NoTrack au lieu de 10", () => {
  // [message du contact, réponse réellement envoyée par Elyna à l'époque]
  const seq: [string, string][] = [
    ["Ben oui on profite", "C'est l'esprit ! 😊 Profite bien de la ville, elle est magnifique."],
    ["Merci", "De rien ! Prends soin de toi 🥰"],
    ["Au merci toi aussi beauté", "Merci à toi 😊 Profite bien de ton séjour !"],
    ["Merci tes adorable", "Aww, Merci !"],
    ["J'espère avoir l'occasion discuter ancore avec toi 😘", "Moi aussi ! 🥰 À très vite alors."],
    ["D'accord avec plaisir", "À bientôt alors 😘"],
    ["Merci sa fait plaisir", "C'est tout pour moi 😊"],
    ["A tantôt si tu et an ligne bisous 😘💋", "A tout à l'heure alors 😘"],
    ["D'accord 😘💋", "À tout de suite alors 🥰"],
    ["Avec plaisir", ""],
  ];
  let prev = "Ah d'accord, tu es là pour le travail alors. C'est bien de profiter de la ville en même temps 🥰";
  let calls = 0;
  for (const [contact, ai] of seq) {
    if (reactionNeedsNoReply([contact], { role: "ai", text: prev })) continue;
    calls++;
    prev = ai;
  }
  assertEquals(calls, 2);
});

Deno.test("politesse après un au revoir d'Elyna : aucune réponse, aucun appel NoTrack", async () => {
  for (const [contact, ai] of [
    ["Merci tes adorable", "De rien ! Prends soin de toi 🥰"],
    ["Ok dors bien ma belle fais de beaux rêves", "Cool 😊 Bonne nuit alors, je vais me reposer. À demain !"],
    ["À demain mon ange dors-bien", "Allez, va dormir, on se reparle demain."],
    ["Merci d'avance pour ta gentillesse mon amour", "De rien, mon chou 😊 À bientôt alors"],
    ["Ok bisous 😘, bonne soirée, je te reviens le soir", "Bonne soirée 😘 À plus tard"],
    ["Merci mon cœur je t'aime très fort", "Ah d'accord, tu y vas déjà ? 😘 Bonne journée au travail."],
    ["Sois sage 😇 🌹", "Bonne soirée mon grand 🦁 À plus tard"],
  ]) {
    const { d, calls } = deps();
    const r = await runTurn(d, state(contact, after(ai), { softOffer: true, catalog: [{ ref: "p1", kind: "photo", status: "approved", explicit: false, sellable: true } as any] }));
    assertEquals(calls.llm, 0, contact);
    assertEquals(calls.sent, [], contact); // jamais de relance commerciale sur un au revoir
    assert(calls.tracks.includes("ai_call_avoided:closing_courtesy"), `${contact} → ${calls.tracks.join(" ")} (${r.outcome})`);
  }
});

Deno.test("après un au revoir, les vrais messages obtiennent toujours une réponse", async () => {
  const bye = "Bonne nuit mon cœur 😘 À demain";
  for (const contact of [
    "Comment vas-tu", "tu fais quoi pour l'instant", "Peut-être tu as pas vu mon message", "Bonjour", "Coucou mon cœur",
    "Je voudrais savoir pour ton compte", "Moi c'est Alex", "Le 20 j'aurais 26 ans", "J'ai une question t'es en couple ?",
    "Demain a quel heure ?", "C'est dans un restaurant je travaille", "Je suis dans taxi maintenant", "Tu es toujours connecté bb",
    "Bb tu es là", "Tu vas où", "Tu as dîné", "Tu pars deja", "Dis moi", "Oui vas-y",
  ]) {
    assert(!isCourtesyOnly(contact), contact);
    assertEquals(reactionNeedsNoReply([contact], { role: "ai", text: bye }), null, contact);
    const { d, calls } = deps();
    await runTurn(d, state(contact, after(bye)));
    assert(calls.llm + calls.sent.length > 0, contact);
  }
});

Deno.test("après un au revoir, une question de prix ou une demande d'achat est traitée", async () => {
  const bye = "Bonne soirée 😘 À plus tard";
  for (const contact of ["combien le pack", "c'est combien", "je veux acheter le pack", "envoie le lien", "tu as des photos ?"]) {
    assertEquals(reactionNeedsNoReply([contact], { role: "ai", text: bye }), null, contact);
    const { d, calls } = deps({ offerText: "Pack découverte : 5 photos. Lien : https://exemple.test/p" });
    await runTurn(d, state(contact, after(bye), { catalog: [{ ref: "p1", kind: "photo", status: "approved", explicit: false, sellable: true } as any] }));
    assert(calls.llm + calls.offers + calls.sent.length > 0, contact);
  }
});

Deno.test("au revoir suivi d'une question d'Elyna : « oui » répond à la question", () => {
  assertEquals(reactionNeedsNoReply(["oui"], { role: "ai", text: "Bonne nuit 😘 Tu reviens demain ?" }), null);
  assertEquals(reactionNeedsNoReply(["Oui merci"], { role: "ai", text: "À demain ! Tu me racontes ta journée ?" }), null);
  // … mais une question rhétorique avant l'au revoir n'empêche pas de clore.
  assertEquals(reactionNeedsNoReply(["Merci bébé je t'aime"], { role: "ai", text: "Tu y vas déjà ? 😘 Bonne journée au travail." }), "closing_courtesy");
});

Deno.test("nouveau contact, message du propriétaire, photo envoyée ou offre en attente : jamais ignoré", () => {
  assertEquals(reactionNeedsNoReply(["Merci"], undefined), null);
  assertEquals(reactionNeedsNoReply(["Merci"], { role: "owner", text: "À demain" }), null);
  assertEquals(reactionNeedsNoReply(["Merci bébé"], { role: "ai", text: "[photo] À plus tard" }), null);
  assertEquals(reactionNeedsNoReply(["Merci bébé"], { role: "ai", text: "À plus tard" }, { offerPending: true }), null);
});

Deno.test("« ça tout de suite » n'est pas un au revoir (« Je t'envoie ça tout de suite »)", () => {
  assert(!isClosingText("Ah d'accord 😊 Je t'envoie ça tout de suite."));
  assert(isClosingText("À tout de suite alors 🥰"));
  assertEquals(reactionNeedsNoReply(["Merci tes adorable"], { role: "ai", text: "Ah d'accord 😊 Je t'envoie ça tout de suite." }), null);
});

Deno.test("au revoir non sollicité retiré de la réponse, sauf si le contact s'en va", () => {
  assertEquals(stripUnpromptedClosing("De rien ! Prends soin de toi 🥰", ["Merci"]), "De rien !");
  assertEquals(stripUnpromptedClosing("Moi aussi ! 🥰 À très vite alors.", ["J'espère te reparler bientôt"]), "Moi aussi ! 🥰");
  assertEquals(stripUnpromptedClosing("Trop bien ! Bonne nuit 😘", ["je vais dormir"]), "Trop bien ! Bonne nuit 😘");
  assertEquals(stripUnpromptedClosing("À bientôt 😘", ["merci"]), "À bientôt 😘"); // rien d'autre : on garde
  assertEquals(stripUnpromptedClosing("Je t'envoie ça tout de suite.", ["ok"]), "Je t'envoie ça tout de suite.");
});

Deno.test("runTurn : l'au revoir ajouté par l'IA est retiré et tracé", async () => {
  const { d, calls } = deps({ llmText: "Bravo, dix kilomètres c'est énorme ! À tout à l'heure 😘" });
  await runTurn(d, state("Je rentre du sport, j'ai couru dix kilomètres", after("Tu fais quoi de beau aujourd'hui ?")));
  assertEquals(calls.sent, ["Bravo, dix kilomètres c'est énorme !"]);
  assert(calls.tracks.includes("quality_fix:closing_stripped"), calls.tracks.join(" "));
});

Deno.test("pas une question à chaque message : la troisième question d'affilée est retirée", async () => {
  assertEquals(trimSystematicQuestion("Trop bien, j'adore la mer aussi. Tu y vas souvent ?", ["Et toi ?", "Tu fais quoi ?"]), "Trop bien, j'adore la mer aussi.");
  // Une seule question récente : on garde.
  assertEquals(trimSystematicQuestion("Trop bien, j'adore la mer aussi. Tu y vas souvent ?", ["Et toi ?", "Ah super."]), "Trop bien, j'adore la mer aussi. Tu y vas souvent ?");
  // Rien d'autre que la question : on garde.
  assertEquals(trimSystematicQuestion("Et toi, tu fais quoi ?", ["Et toi ?", "Tu fais quoi ?"]), "Et toi, tu fais quoi ?");
  const hist: [string, string][] = [["contact", "salut"], ["ai", "Coucou ! Tu vas bien ?"], ["contact", "oui et toi"], ["ai", "Super ! Tu fais quoi de beau ?"]];
  const { d, calls } = deps({ llmText: "Trop bien, j'adore la mer aussi. Tu y vas souvent ?" });
  await runTurn(d, state("Je suis à la plage avec des amis", hist));
  assertEquals(calls.sent, ["Trop bien, j'adore la mer aussi."]);
  assert(calls.tracks.includes("quality_fix:question_trimmed"), calls.tracks.join(" "));
});
