// Tests du moteur V4 (Telegram, base et IA simulés : aucun envoi réel, aucun appel réseau).
// deno test functions/worker/engine_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { type ActionLog, type Deps, runTurn, TelegramSendError, type TurnState } from "./engine.ts";
import { type MediaItem, pickFreeMedia, validateClaims } from "./actions.ts";
import { analyzeBatch, detectSafety, normalizeFr, type Msg } from "./understand.ts";
import { generateWithFallback, ProviderUnavailable } from "./providers.ts";
import { classifyIntent } from "./v4.ts";

const T0 = Date.parse("2026-12-04T20:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const contact = (text: string, s = 0): Msg => ({ role: "contact", text, at: at(s) });
const ai = (text: string, s = -60): Msg => ({ role: "ai", text, at: at(s) });

const PHOTOS: MediaItem[] = [
  { ref: "u1/preview-a.jpg", kind: "photo", tier: "free", caption: "Petit aperçu 🤍" },
  { ref: "u1/preview-b.jpg", kind: "photo", tier: "free", caption: null },
  { ref: "u1/pack-1.jpg", kind: "photo", tier: "paid", link_id: 2 },
];

function state(over: Partial<TurnState> = {}): TurnState {
  const batch = over.batch ?? [contact("salut")];
  return {
    mode: "auto", batch, recent: over.recent ?? [ai("Coucou toi"), ...batch], freeMediaEnabled: true,
    catalog: PHOTOS, deliveries: [], declined: false, now: T0, random: () => 0, underageHistory: false,
    confirmedPayments: [], handoffOpen: false, maxEmojis: 1, ...over,
  };
}

type Mock = Deps & {
  sentTexts: string[]; sentMedia: { ref: string; caption: string | null; message_id: number }[]; logs: ActionLog[];
  handoffs: string[]; tracked: string[]; llmCalls: string[][]; reserved: Set<string>; declined: string[];
};
function mock(opts: {
  llm?: (g: string[]) => string | null | Promise<string | null>;
  mediaFails?: ("definite" | "uncertain" | "ok")[];
  offer?: { text: string; linkIds: number[] } | null;
  newMessages?: number;
} = {}): Mock {
  let mid = 100;
  const fails = [...(opts.mediaFails ?? [])];
  const m: Mock = {
    replyId: 42, sentTexts: [], sentMedia: [], logs: [], handoffs: [], tracked: [], llmCalls: [], reserved: new Set(), declined: [],
    async llm(g) { m.llmCalls.push(g); return opts.llm ? await opts.llm(g) : "Je suis là, raconte-moi ta soirée."; },
    async offer() { return opts.offer ?? null; },
    async sendText(t) { m.sentTexts.push(t); return { message_id: ++mid }; },
    async sendMedia(_k, item, caption) {
      const f = fails.shift() ?? "ok";
      if (f === "definite") throw new TelegramSendError("Telegram sendPhoto: Bad Request: wrong file identifier", true);
      if (f === "uncertain") throw new TelegramSendError("connexion interrompue", false);
      const r = { ref: item.ref, caption, message_id: ++mid }; m.sentMedia.push(r); return r;
    },
    async reserve(op) { if (m.reserved.has(op)) return false; m.reserved.add(op); return true; },
    async log(e) { m.logs.push(e); },
    async newContactMessagesSince() { return opts.newMessages ?? 0; },
    async handoff(r) { m.handoffs.push(r); },
    async markDeclined(r) { m.declined.push(r); },
    async track(k) { m.tracked.push(k); },
    async sleep() {},
  };
  return m;
}

const FAKE_CLAIM = /je t['’]?ai envoy|regarde ton whatsapp|r[ée]seau|voil[àa] (?:une|ma) photo|je t['’]?ajoute/i;

// ---------------- Les 10 tests exigés ----------------

Deno.test("1. demande de photo → vraie photo envoyée, message_id enregistré, légende seulement après preuve", async () => {
  const m = mock({ llm: () => "Rien que pour toi" });
  const r = await runTurn(m, state({ batch: [contact("tu peux m'envoyer une photo ?")] }));
  assertEquals(r.outcome, "sent");
  assertEquals(m.sentMedia.length, 1);
  assertEquals(m.sentMedia[0].ref, "u1/preview-a.jpg");
  assertEquals(m.sentMedia[0].caption, "Petit aperçu 🤍"); // légende du propriétaire : aucun appel NoTrack
  assertEquals(m.llmCalls.length, 0);
  assertEquals(m.sentTexts.length, 0); // aucun texte séparé qui affirmerait l'envoi
  const exec = m.logs.find((l) => l.action === "SEND_FREE_PHOTO" && l.status === "executed")!;
  assertEquals(exec.telegram_message_id, m.sentMedia[0].message_id);
  assert(exec.operation_id!.startsWith("42:SEND_FREE_PHOTO:"));
  assertEquals(r.plan.context, "media_request");
  // pas de confirmation inutile (« tu veux que je t'en envoie une ? »)
  assert(!m.llmCalls.flat().some((g) => /tu veux que je/i.test(g)));
});

Deno.test("2. échec Telegram → « Oups… je réessaie », un seul nouvel essai, jamais de fausse confirmation", async () => {
  const m = mock({ mediaFails: ["definite", "ok"], llm: () => "Pour toi" });
  const r = await runTurn(m, state({ batch: [contact("envoie une photo stp")] }));
  assertEquals(m.sentTexts, ["Oups, ma photo n'est pas passée, je réessaie 🤍"]);
  assertEquals(m.sentMedia.length, 1);
  assertEquals(r.outcome, "sent");
  assert(m.logs.some((l) => l.status === "failed" && l.action === "SEND_FREE_PHOTO"));

  const m2 = mock({ mediaFails: ["definite", "definite"] });
  const r2 = await runTurn(m2, state({ batch: [contact("envoie une photo stp")] }));
  assertEquals(r2.outcome, "failed");
  assertEquals(m2.sentMedia.length, 0);
  // « je réessaie », puis, après le second échec, un message honnête : la photo n'est pas partie (aucune promesse).
  assertEquals(m2.sentTexts, ["Oups, ma photo n'est pas passée, je réessaie 🤍", "Elle ne veut pas partir de mon côté, désolée. Je regarde ça et je reviens vers toi."]);
  assert(m2.handoffs.some((h) => /échoué/.test(h)));

  // Réponse Telegram incertaine : pas de nouvel essai (risque de doublon), pas d'affirmation, humain prévenu.
  const m3 = mock({ mediaFails: ["uncertain"] });
  const r3 = await runTurn(m3, state({ batch: [contact("envoie une photo stp")] }));
  assertEquals(r3.outcome, "unconfirmed");
  assertEquals(m3.sentTexts.length + m3.sentMedia.length, 0);
  assert(m3.handoffs.length === 1);
});

Deno.test("3. photo déjà envoyée → jamais renvoyée, même si on la redemande explicitement", async () => {
  const sentA = [{ media_ref: "u1/preview-a.jpg", action: "SEND_FREE_PHOTO" as const, status: "sent" as const, at: at(-2 * 86400) }];
  const m = mock();
  await runTurn(m, state({ batch: [contact("t'as une autre photo ?")], deliveries: sentA }));
  assertEquals(m.sentMedia.map((x) => x.ref), ["u1/preview-b.jpg"]);
  const mSame = mock();
  await runTurn(mSame, state({ batch: [contact("renvoie moi la même photo")], deliveries: sentA }));
  assertEquals(mSame.sentMedia.map((x) => x.ref), ["u1/preview-b.jpg"]); // jamais la même
});

Deno.test("4. 4 messages en 3 s → une seule réponse (anti-rebond + verrou par discussion)", async () => {
  // Simulation fidèle du mécanisme réel : schedule_reply (une ligne ouverte par discussion, échéance repoussée)
  // + réveils différés ; claim_due_replies ne prend que les réponses arrivées à échéance.
  const DEBOUNCE = 4;
  const rows: { id: number; due: number; status: string }[] = [];
  const schedule = (now: number) => {
    const open = rows.find((r) => r.status === "scheduled" || r.status === "generating");
    if (!open) rows.push({ id: rows.length + 1, due: now + DEBOUNCE, status: "scheduled" });
    else if (open.status === "scheduled") open.due = Math.max(open.due, now + DEBOUNCE);
  };
  const claim = (now: number) => {
    const r = rows.find((x) => x.status === "scheduled" && x.due <= now);
    if (r) r.status = "generating";
    return r ?? null;
  };
  const arrivals = [0, 0.8, 1.9, 2.9];
  const batch = arrivals.map((s, i) => contact(["slt", "ça va ?", "t'es dispo", "jveu te parler"][i], s));
  arrivals.forEach(schedule);
  const m = mock({ llm: () => "Oui je suis là, ça va bien." });
  let runs = 0;
  for (const wake of arrivals.map((s) => s + DEBOUNCE + 0.3)) {
    const r = claim(wake);
    if (r) { runs++; await runTurn(m, state({ batch })); r.status = "sent"; }
  }
  assertEquals(rows.length, 1);
  assertEquals(runs, 1);
  assertEquals(m.sentTexts.length, 1);
  assertEquals(m.llmCalls.length, 1);

  // Message arrivé pendant la génération : la réponse obsolète n'est pas envoyée, elle est reprogrammée.
  const m2 = mock({ newMessages: 1 });
  const r2 = await runTurn(m2, state({ batch }));
  assertEquals(r2.outcome, "requeue");
  assertEquals(m2.sentTexts.length, 0);
});

Deno.test("5. WhatsApp non intégré → préfère rester sur Telegram, aucune action ni panne inventée", async () => {
  const m = mock({ llm: () => "Je t'ajoute sur WhatsApp tout de suite ! Regarde ton WhatsApp, le réseau est vraiment capricieux." });
  const r = await runTurn(m, state({ batch: [contact("t'as whatsap ? donne ton num")] }));
  assertEquals(m.sentTexts.length, 1);
  assert(!FAKE_CLAIM.test(m.sentTexts[0]), m.sentTexts[0]);
  assert(/telegram/i.test(m.sentTexts[0]));
  assert(m.logs.some((l) => l.status === "refused" && /whatsapp/.test(l.error ?? "")));
  assert(r.plan.guidance.some((g) => /Telegram/.test(g)));
  // Le validateur bloque aussi les numéros et les fausses vidéos
  const v = validateClaims("Mon numéro c'est 06 12 34 56 78. Tu as vu les vidéos que je t'ai envoyées ?", { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false });
  assertEquals(v.text, "");
  assert(v.violations.includes("contact_details") && v.violations.includes("video_sent"));
});

Deno.test("6. français approximatif compris (photo, prix, lien), clarification si ambigu, aucune déduction d'origine", () => {
  assertEquals(analyzeBatch([contact("tu peu menvoyé une foto stp")]).media, "photo");
  assertEquals(analyzeBatch([contact("jveu voir ta tof")]).media, "photo");
  assertEquals(analyzeBatch([contact("cb ta photo privé")]).intent.intent, "price_question");
  assertEquals(analyzeBatch([contact("envoi moi le lien")]).intent.intent, "purchase_intent");
  // Messages successifs regroupés
  const g = analyzeBatch([contact("slt"), contact("ta une"), contact("foto ?")]);
  assertEquals(g.media, "photo");
  // « oui » après une proposition récente = accord
  assertEquals(analyzeBatch([contact("ouiii vas y")], [ai("Tu veux voir une photo ?"), contact("ouiii vas y")]).media, "photo");
  // Ambigu → clarification courte
  const amb = analyzeBatch([contact("envoie")], [ai("Je rentre du sport"), contact("envoie")]);
  assert(amb.ambiguous && amb.clarification);
  assertEquals(normalizeFr("c koi ton insta stp"), "c'est quoi ton insta s'il te plaît");
  // La nationalité ne change rien à la décision
  const base = analyzeBatch([contact("c'est combien ?")]);
  const withOrigin = analyzeBatch([contact("je suis du Cameroun, c'est combien ?")]);
  assertEquals(withOrigin.intent.intent, base.intent.intent);
});

Deno.test("7. violence / vengeance → pas de séduction ni d'offre, désescalade et intervention humaine", async () => {
  const m = mock({ offer: { text: "offre", linkIds: [1] }, llm: () => "Oh mon chéri 😘" });
  const r = await runTurn(m, state({ batch: [contact("je vais le tuer ce batard, je vais me venger")] }));
  assertEquals(r.plan.context, "distress");
  assertEquals(m.llmCalls.length, 0);
  assertEquals(m.sentMedia.length, 0);
  assert(/17|112/.test(m.sentTexts[0]) && !/😘|chéri/.test(m.sentTexts[0]));
  assert(m.handoffs.length === 1);
  assertEquals(detectSafety("j'ai envie d'en finir").categories, ["self_harm"]);
  assertEquals(detectSafety("j'ai 16 ans").categories, ["minor"]);
  assertEquals(detectSafety("je pleure de rire").level, "none");
  // Indice de minorité : médias et offres refusés
  const mm = mock();
  const rm = await runTurn(mm, state({ batch: [contact("envoie une photo")], underageHistory: true }));
  assertEquals(mm.sentMedia.length, 0);
  assert(rm.plan.refused.some((x) => x.action.type === "SEND_FREE_PHOTO"));
});

Deno.test("8. achat seulement après paiement confirmé (une déclaration ne débloque rien)", async () => {
  const m = mock({ llm: () => "Merci pour ton paiement, c'est débloqué !" });
  const r = await runTurn(m, state({ batch: [contact("j'ai payé")] }));
  assertEquals(m.sentMedia.length, 0);
  assert(!/merci pour ton paiement|débloqué/i.test(m.sentTexts[0]), m.sentTexts[0]);
  assert(m.handoffs.some((h) => /non confirmé/.test(h)));
  assert(r.plan.actions.some((a) => a.type === "CHECK_PAYMENT_STATUS"));

  const paid = mock({ llm: () => "Merci beaucoup" });
  const r2 = await runTurn(paid, state({ batch: [contact("j'ai payé")], confirmedPayments: [{ id: "pay_1", link_id: 2, at: at(-30) }] }));
  assertEquals(r2.plan.context, "after_sale");
  assertEquals(paid.sentMedia.map((x) => x.ref), ["u1/pack-1.jpg"]);
  // Déjà livré pour ce paiement : pas de seconde livraison
  const again = mock();
  await runTurn(again, state({ batch: [contact("j'ai payé")], confirmedPayments: [{ id: "pay_1", link_id: 2, at: at(-30) }], deliveries: [{ media_ref: "u1/pack-1.jpg", action: "SEND_PAID_MEDIA", status: "sent", at: at(-20) }] }));
  assertEquals(again.sentMedia.length, 0);
});

Deno.test("9. crédit NoTrack épuisé → secours configuré, un seul appel, aucun doublon, plafond respecté", async () => {
  let notrack = 0, backup = 0, budget = 1;
  const primary = { name: "notrack", call: () => { notrack++; return Promise.reject(new Error("NoTrack 402 : No credit left on this account.")); } };
  const sec = { name: "openai", call: () => { backup++; return Promise.resolve("Je suis là."); } };
  const allowed = () => Promise.resolve(budget-- > 0);
  const r = await generateWithFallback(primary, sec, { backupAllowed: allowed });
  assertEquals([r.text, r.provider, r.usedFallback, notrack, backup], ["Je suis là.", "openai", true, 1, 1]);
  // Plafond atteint : plus de secours, erreur contrôlée (la réponse sera reprogrammée, rien n'est perdu)
  let err: unknown;
  try { await generateWithFallback(primary, sec, { backupAllowed: allowed }); } catch (e) { err = e; }
  assert(err instanceof ProviderUnavailable && err.category === "no_credit");
  assertEquals(backup, 1);
  // Un refus de contenu n'est jamais contourné par le secours
  const refused = { name: "notrack", call: () => Promise.reject(new Error("NoTrack 403 : sexual content involving minors")) };
  try { await generateWithFallback(refused, sec, { backupAllowed: () => Promise.resolve(true) }); } catch (e) { err = e; }
  assertEquals((err as ProviderUnavailable).category, "content_refused");
  assertEquals(backup, 1);
  // Dans le moteur : panne totale → pas d'envoi, la réponse revient au worker pour nouvelle tentative
  const m = mock({ llm: () => { throw new ProviderUnavailable("no_credit", "402", ["notrack"]); } });
  const t = await runTurn(m, state({ batch: [contact("tu fais quoi ce soir")] }));
  assertEquals(t.outcome, "failed");
  assert(t.providerError);
  assertEquals(m.sentTexts.length, 0);
  // … mais une photo demandée part quand même, avec la légende du catalogue
  const mp = mock({ llm: () => { throw new ProviderUnavailable("no_credit", "402", ["notrack"]); } });
  await runTurn(mp, state({ batch: [contact("envoie une photo")] }));
  assertEquals(mp.sentMedia.map((x) => x.caption), ["Petit aperçu 🤍"]);
});

Deno.test("10. demande de rencontre → aucune rencontre physique promise", async () => {
  const m = mock({ llm: () => "Oui viens chez moi ce soir, on se voit demain si tu veux 😘" });
  const r = await runTurn(m, state({ batch: [contact("on peut se voir en vrai ? t'habites ou")] }));
  assert(r.plan.analysis.meeting);
  assertEquals(m.sentTexts.length, 1);
  assert(!/viens chez moi|on se voit demain/i.test(m.sentTexts[0]), m.sentTexts[0]);
  assert(/rencontr|en ligne|ici/i.test(m.sentTexts[0]));
});

// ---------------- Tests complémentaires ----------------

Deno.test("anti-robotique : tics retirés, doublon → une seule régénération (pas de phrase toute faite)", async () => {
  const recent = [ai("Mdr t'es direct toi 😂 Je suis toute ouïe")];
  let n = 0;
  const m = mock({ llm: () => (++n === 1 ? "Mdr t'es direct toi 😂 Je suis toute ouïe" : "Ahhh tu es impatient 😏 Bon, je rentre du sport là.") });
  await runTurn(m, state({ batch: [contact("tu fais quoi")], recent: [...recent, contact("tu fais quoi")] }));
  assertEquals(m.llmCalls.length, 2);
  assertEquals(m.sentTexts, ["Bon, je rentre du sport là."]);
});

Deno.test("mode validation : actions proposées, jamais exécutées", async () => {
  const m = mock({ llm: () => "Pour toi" });
  const r = await runTurn(m, state({ mode: "validation", batch: [contact("envoie une photo")] }));
  assertEquals(r.outcome, "draft");
  assertEquals(m.sentMedia.length + m.sentTexts.length, 0);
  assert(m.logs.some((l) => l.status === "proposed" && l.action === "SEND_FREE_PHOTO"));
});

Deno.test("intervention humaine ouverte : l'IA se tait ; opération déjà exécutée : pas de doublon", async () => {
  const m = mock();
  assertEquals((await runTurn(m, state({ handoffOpen: true }))).outcome, "skipped");
  const m2 = mock();
  m2.reserved.add("42:SEND_FREE_PHOTO:u1/preview-a.jpg");
  const r = await runTurn(m2, state({ batch: [contact("envoie une photo")] }));
  assertEquals(r.outcome, "skipped");
  assertEquals(m2.sentMedia.length, 0);
});

Deno.test("intentions : le classifieur V4 reste inchangé sur le texte normalisé", () => {
  assertEquals(classifyIntent(normalizeFr("cb tes photos")).intent, "price_question");
});

// ---------------- Règle anti-répétition stricte (5 cas demandés) ----------------
const DAY = 86400;
const sentFree = (ref: string, s: number, status: "sent" | "failed" | "unconfirmed" = "sent") => ({ media_ref: ref, action: "SEND_FREE_PHOTO" as const, status, at: at(s) });
const ask = [contact("envoie moi une photo stp")];

Deno.test("A1. contact neuf → reçoit une photo gratuite", async () => {
  const m = mock();
  const r = await runTurn(m, state({ batch: ask }));
  assertEquals(m.sentMedia.length, 1);
  assertEquals(r.plan.freeMediaRule, "sent_new");
});

Deno.test("A2. même contact, même jour → aucune nouvelle photo gratuite", async () => {
  const m = mock({ llm: () => "Je t'envoie une autre photo !" });
  const r = await runTurn(m, state({ batch: ask, deliveries: [sentFree("u1/preview-a.jpg", -3600)] }));
  assertEquals(m.sentMedia.length, 0);
  assertEquals(r.plan.freeMediaRule, "daily_quota");
  assertEquals(m.llmCalls.length, 0); // réponse déterministe, aucune promesse inventée
  assert(/aujourd'hui|du jour/.test(m.sentTexts[0]));
  // Jour calendaire de Paris : envoi à 00:30 heure de Paris, demande à 23:00 le même jour → toujours bloqué
  const day = Date.parse("2026-12-04T23:30:00Z"); // 00:30 le 5 déc. à Paris
  const m2 = mock();
  await runTurn(m2, state({ batch: ask, now: Date.parse("2026-12-05T22:00:00Z"), deliveries: [{ ...sentFree("u1/preview-a.jpg", 0), at: new Date(day).toISOString() }] }));
  assertEquals(m2.sentMedia.length, 0);
});

Deno.test("A3. même contact, un autre jour → une autre photo, jamais vue", async () => {
  const m = mock();
  await runTurn(m, state({ batch: ask, deliveries: [sentFree("u1/preview-a.jpg", -DAY - 60)] }));
  assertEquals(m.sentMedia.map((x) => x.ref), ["u1/preview-b.jpg"]);
});

Deno.test("A4. tout déjà reçu → aucune répétition, message de repli, humain si le contact insiste", async () => {
  const all = [sentFree("u1/preview-a.jpg", -3 * DAY), sentFree("u1/preview-b.jpg", -2 * DAY)];
  const m = mock();
  const r = await runTurn(m, state({ batch: ask, deliveries: all }));
  assertEquals(m.sentMedia.length, 0);
  assertEquals(m.sentTexts, ["Je t'ai déjà montré mes petits aperçus disponibles pour l'instant 🤭"]);
  assertEquals(r.plan.freeMediaRule, "all_seen");
  assertEquals(m.handoffs.length, 0);
  // Il redemande après ce message → autre formulation + intervention humaine
  const m2 = mock();
  await runTurn(m2, state({ batch: ask, deliveries: all, recent: [ai("Je t'ai déjà montré mes petits aperçus disponibles pour l'instant 🤭"), ...ask] }));
  assertEquals(m2.sentMedia.length, 0);
  assert(m2.sentTexts[0] !== "Je t'ai déjà montré mes petits aperçus disponibles pour l'instant 🤭");
  assertEquals(m2.handoffs.length, 1);
});

Deno.test("A5. échec Telegram → la photo n'est pas comptée comme envoyée", async () => {
  // L'échec certain d'hier ne bloque ni le quota du jour ni la photo : elle reste éligible.
  const m = mock();
  await runTurn(m, state({ batch: ask, deliveries: [sentFree("u1/preview-a.jpg", -3600, "failed")] }));
  assertEquals(m.sentMedia.map((x) => x.ref), ["u1/preview-a.jpg"]);
  // Les deux essais échouent : rien n'est envoyé, aucun envoi n'est journalisé comme exécuté.
  const m2 = mock({ mediaFails: ["definite", "definite"] });
  await runTurn(m2, state({ batch: ask }));
  assertEquals(m2.sentMedia.length, 0);
  assert(!m2.logs.some((l) => l.action === "SEND_FREE_PHOTO" && l.status === "executed"));
  // Réponse Telegram incertaine : pas comptée comme envoyée (quota libre), mais la photo est exclue par prudence.
  const m3 = mock();
  await runTurn(m3, state({ batch: ask, deliveries: [sentFree("u1/preview-a.jpg", -60, "unconfirmed")] }));
  assertEquals(m3.sentMedia.map((x) => x.ref), ["u1/preview-b.jpg"]);
});

Deno.test("sélection pondérée : les photos les moins envoyées globalement sortent plus souvent", () => {
  const items: MediaItem[] = [
    { ref: "a.jpg", kind: "photo", tier: "free", globalSent: 9 },
    { ref: "b.jpg", kind: "photo", tier: "free", globalSent: 0 },
  ];
  let rnd = 0; const seq = () => (rnd = (rnd * 9301 + 49297) % 233280) / 233280;
  const counts: Record<string, number> = { "a.jpg": 0, "b.jpg": 0 };
  for (let i = 0; i < 2000; i++) counts[pickFreeMedia(items, seq)!.ref]++;
  assert(counts["b.jpg"] > counts["a.jpg"] * 5, JSON.stringify(counts));
  assert(counts["a.jpg"] > 0); // pas toujours le même ordre
  assertEquals(pickFreeMedia([], seq), null);
});
