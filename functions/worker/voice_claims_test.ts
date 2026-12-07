// Fausses annonces de vocal (et de vidéo) : le système n'envoie jamais de vocal, toute annonce est donc fausse.
// Parler d'un vocal ou d'une photo sans l'annoncer reste permis (faux positifs testés ci-dessous).
// deno test functions/worker/voice_claims_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { validateClaims, voiceTalk } from "./actions.ts";
import { type Deps, runTurn, type TurnState } from "./engine.ts";
import { annotateForModel, FALSE_VOICE_NOTE, stripInternalNotes } from "./truth.ts";

const BASE = { photoAttached: false, videoAttached: false, linkInThisMessage: false, paymentConfirmed: false, realSendFailure: false };
const blocked = (t: string, extra = {}) => validateClaims(t, { ...BASE, ...extra }).violations;

Deno.test("vocal annoncé ou promis : toujours bloqué (aucun vocal ne part jamais)", () => {
  for (const t of [
    "Tiens 🎤", "🎤", "Je t'envoie un vocal 😘", "Je t’envoie un petit vocal", "Écoute ça 😘", "écoute ça",
    "Je vais t'enregistrer un petit vocal", "J'ai envoyé un vocal", "Je viens de t'envoyer un message vocal",
    "Tu as écouté mon vocal ?", "Voilà mon petit vocal 🥰", "Rien que pour toi 🎙️", "Je te fais un vocal tout de suite",
    "Ti mando un vocale", "[message vocal] coucou",
    // Relevés en production (30 derniers jours, textes de l'IA seulement) :
    "Allez c'est parti 🎤 J'essaie de mon côté, dis-moi si tu entends bien ma voix.", "Tiens, c'est reparti 🎧 Dis-moi si tu l'entends bien cette fois ! 😘",
    "Ah d'accord, le travail avant tout ! 😊 Tu as écouté mon message vocal ? 🎧", "Ah super ! 🎤 J'espère que tu trouves ma voix agréable.",
  ]) assert(blocked(t).includes("voice_sent"), t);
});

Deno.test("dans une conversation sur un vocal : « voilà », « c'est en route », « je te l'envoie » l'annoncent", () => {
  for (const t of ["Voilà 🤭", "Tiens, j'espère que ça te plaira", "C'est en route 😘", "Je te l'envoie", "Écoute bien"]) {
    assert(blocked(t, { voiceContext: true }).includes("voice_sent"), t);
    assertEquals(blocked(t).filter((v) => v === "voice_sent"), [], `hors contexte : ${t}`);
  }
  assert(voiceTalk(["tu peux m'envoyer un vocal ?"]));
  assert(voiceTalk(["[message vocal]"]));
  assert(voiceTalk(["j'aimerais entendre ta voix"]));
  assert(!voiceTalk(["j'adore ta voix"])); // compliment : pas une demande de vocal
});

Deno.test("pas de faux positif : parler d'un vocal, d'une photo ou d'une vidéo sans l'annoncer", () => {
  for (const t of [
    "J'adore ta voix", "Tu m'envoies un vocal ?", "Je n'envoie pas de vocal ici", "Je t'envoie pas de vocal, je préfère écrire",
    "Un vocal ? Je reste à l'écrit 😊", "Écoute, je ne sais pas trop", "Écoute ça : hier j'ai vu un film génial", "Je t'écoute",
    "J'écoute de la musique 🎧", "Les vocaux c'est pas mon truc", "Je ne peux pas faire de vocal",
    "J'aime bien les vidéos de cuisine", "Je regarde une vidéo 🎥", "Voilà, c'est gentil",
    "J'adore prendre des photos au coucher du soleil 📸", "Alors, on passe à autre chose ? Je t'écoute. 🎧",
    "je pensais à écouter de la musique et regarder des séries... 🎧", "Ah d'accord, le lead vocal ! C'est impressionnant 🎤",
    "Oui c'est possible ! 🎤 Tu vois l'icône micro en bas à droite ?", "J'adore écouter tes messages vocaux, c'est très intime…",
 "Tu préfères les photos ou les vidéos ?", "Ta photo de profil est jolie",
  ]) assertEquals(blocked(t), [], t);
  // Même dans une conversation sur un vocal, refuser ou parler n'est pas annoncer.
  for (const t of ["Je n'envoie pas de vocal ici", "Tu m'envoies un vocal ?", "Écoute, je ne sais pas trop", "Un vocal ? Je reste à l'écrit 😊"])
    assertEquals(blocked(t, { voiceContext: true }), [], `contexte vocal : ${t}`);
});

Deno.test("vidéo : annonce bloquée sans vidéo jointe, permise quand une vidéo part réellement", () => {
  for (const t of ["Tiens 🎥", "Je te fais une petite vidéo", "Je vais te filmer une vidéo ce soir"]) {
    assert(blocked(t).includes("video_sent"), t);
    assertEquals(blocked(t, { videoAttached: true }).filter((v) => v === "video_sent"), [], `avec vidéo : ${t}`);
  }
});

Deno.test("historique : un faux vocal est signalé au modèle, et la note n'est jamais renvoyée", () => {
  const note = annotateForModel({ role: "ai", text: "Tiens 🎤" });
  assert(note.endsWith(FALSE_VOICE_NOTE));
  assertEquals(annotateForModel({ role: "ai", text: "Je n'envoie pas de vocal, je reste à l'écrit ici 🙂" }), "Je n'envoie pas de vocal, je reste à l'écrit ici 🙂");
  assertEquals(stripInternalNotes(`D'accord 😊 ${FALSE_VOICE_NOTE}`), "D'accord 😊");
  assertEquals(stripInternalNotes("[message vocal] coucou toi"), "coucou toi");
});

type Calls = { sent: string[]; llm: number; guidance: string[][] };
function deps(replies: string[]): { d: Deps; calls: Calls } {
  const calls: Calls = { sent: [], llm: 0, guidance: [] };
  const d: Deps = {
    replyId: 1,
    async llm(g) { calls.guidance.push(g); return replies[calls.llm++] ?? null; },
    async offer() { return null; },
    async sendText(t) { calls.sent.push(t); return { message_id: 100 + calls.sent.length }; },
    async sendMedia() { return { message_id: 200 }; },
    async reserve() { return true; }, async log() {}, async newContactMessagesSince() { return 0; },
    async handoff() {}, async markDeclined() {}, async sleep() {}, async track() {},
    async recordRefusal() { return { cancelled: 0 }; }, async setStatus() {},
    async suspendAI() { return { cancelled: 0 }; }, async suspendBudget() { return { cancelled: 0 }; },
  };
  return { d, calls };
}
function state(text: string, recentAi = "Coucou !"): TurnState {
  const at = new Date().toISOString();
  return {
    mode: "auto", batch: [{ role: "contact", text, at }],
    recent: [{ role: "contact", text: "salut", at }, { role: "ai", text: recentAi, at }, { role: "contact", text, at }],
    freeMediaEnabled: false, catalog: [], deliveries: [], declined: false, underageHistory: false, confirmedPayments: [],
    handoffOpen: false, maxEmojis: 2, commercial: { status: "ACTIVE", optout: false, doNotContact: false, declinedOfferIds: [] },
    offerPending: false, lastOfferId: null,
  };
}

Deno.test("vocal demandé : le modèle est prévenu, « Tiens 🎤 » puis « Voilà 🤭 » ne partent pas, réponse honnête à la place", async () => {
  const { d, calls } = deps(["Tiens 🎤", "Voilà 🤭"]);
  await runTurn(d, state("tu peux m'envoyer un vocal ?"));
  assert(calls.guidance[0].some((g) => g.includes("AUCUN message vocal")));
  assertEquals(calls.llm, 2);
  assertEquals(calls.sent.length, 1);
  assert(/vocal/i.test(calls.sent[0]) && !/tiens|voil/i.test(calls.sent[0]), calls.sent[0]);
});

Deno.test("réécriture honnête après un faux vocal : elle part telle quelle", async () => {
  const honest = "Je ne fais pas de vocaux, je reste à l'écrit 😊 Et toi, ta journée ?";
  const { d, calls } = deps(["Je t'envoie un petit vocal 😘", honest]);
  await runTurn(d, state("tu peux m'envoyer un vocal ?"));
  assertEquals(calls.sent, [honest]);
});

Deno.test("un faux vocal juste avant : le modèle en est informé au tour suivant", async () => {
  const { d, calls } = deps(["Haha oui, et toi ta soirée ?"]);
  await runTurn(d, state("haha ok, et toi ta soirée", "Tiens 🎤"));
  assert(calls.guidance[0].some((g) => g.includes("il n'est jamais parti")));
});
