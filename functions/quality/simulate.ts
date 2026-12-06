// Qualité IA — laboratoire de simulation (pur : aucun réseau, aucune base, aucun Telegram).
//
// Rejoue une conversation SYNTHÉTIQUE dans le vrai moteur de décision du worker (runTurn) :
// compréhension, intention, actions prévues, protections, contrôle qualité, cycle d'envoi.
// Le modèle de langage est remplacé par la réponse candidate saisie par le propriétaire (version A, version B) :
// on teste ce que le système ferait de CETTE réponse, sans appel NoTrack ni coût. Les envois sont simulés :
// aucun message, aucun média, aucun paiement ne part. Rien n'est écrit en base.
import { type Deps, runTurn, type TurnState, TelegramSendError } from "../worker/engine.ts";
import type { MediaItem } from "../worker/actions.ts";
import type { Msg } from "../worker/understand.ts";
import { costUsd, type Price } from "../worker/budget.ts";
import { analyzeConversation, type Anomaly, type QMsg } from "./rules.ts";

export const SIM_MAX_MESSAGES = 30;
export const SIM_MAX_TEXT = 600;

export type SimOptions = {
  suspended?: boolean;          // contact en « Pas payé » : l'IA ne répond pas
  handoffOpen?: boolean;        // reprise humaine en cours
  doNotContact?: boolean;
  commercialOptout?: boolean;
  offerPending?: boolean;
  freeMediaEnabled?: boolean;
  telegramTimeout?: boolean;    // Telegram ne répond pas pendant l'envoi
  resumeAfterCrash?: boolean;   // le worker a été interrompu après avoir réservé l'envoi, puis reprend la même réponse
};
export type SimInput = {
  messages: { role: "contact" | "ai" | "owner"; text: string }[]; // dernière série de messages du contact = lot à traiter
  candidate: string;                                               // réponse « du modèle » à tester
  options?: SimOptions;
};
export type SimEvent = { step: string; detail: string };
export type SimResult = {
  outcome: string;
  reason: string | null;
  intent: string;
  planned_actions: string[];
  refused_actions: { action: string; reason: string }[];
  guidance: string[];
  sent: { kind: "text" | "photo" | "video"; text: string | null }[];
  model_calls: number;
  estimated_cost_usd: number | null;
  events: SimEvent[];
  anomalies: Pick<Anomaly, "kind" | "severity" | "certainty" | "description">[];
  simulated: true;
};

/** Valide l'entrée du laboratoire (taille, rôles) : aucune donnée réelle n'est nécessaire ni acceptée en masse. */
export function validateSimInput(x: unknown): { ok: true; input: SimInput } | { ok: false; error: string } {
  const v = x as Partial<SimInput>;
  if (!v || !Array.isArray(v.messages) || !v.messages.length) return { ok: false, error: "Ajoute au moins un message du contact." };
  if (v.messages.length > SIM_MAX_MESSAGES) return { ok: false, error: `${SIM_MAX_MESSAGES} messages au maximum.` };
  const messages = [];
  for (const m of v.messages) {
    if (!m || !["contact", "ai", "owner"].includes(m.role as string)) return { ok: false, error: "Rôle de message invalide." };
    const text = String(m.text ?? "").slice(0, SIM_MAX_TEXT);
    if (!text.trim()) return { ok: false, error: "Message vide." };
    messages.push({ role: m.role, text });
  }
  if (messages[messages.length - 1].role !== "contact") return { ok: false, error: "Le dernier message doit venir du contact." };
  const candidate = String(v.candidate ?? "").slice(0, SIM_MAX_TEXT);
  const o = (v.options ?? {}) as Record<string, unknown>;
  const options: SimOptions = {};
  for (const k of ["suspended", "handoffOpen", "doNotContact", "commercialOptout", "offerPending", "freeMediaEnabled", "telegramTimeout", "resumeAfterCrash"] as const) if (o[k] === true) options[k] = true;
  return { ok: true, input: { messages: messages as SimInput["messages"], candidate, options } };
}

const SIM_CATALOG: MediaItem[] = [
  { ref: "simulation/photo-gratuite-1.jpg", kind: "photo", tier: "free", caption: null, label: "photo gratuite fictive (selfie)" },
  { ref: "simulation/photo-gratuite-2.jpg", kind: "photo", tier: "free", caption: null, label: "photo gratuite fictive (miroir)" },
];

export async function simulate(input: SimInput, ctx: { now: number; price: Price | null; avgTokens: { in: number; out: number } | null }): Promise<SimResult> {
  const o = input.options ?? {};
  const events: SimEvent[] = [];
  const sent: SimResult["sent"] = [];
  let modelCalls = 0;
  const base = ctx.now - input.messages.length * 60_000;
  const all: Msg[] = input.messages.map((m, i) => ({ role: m.role, text: m.text, at: new Date(base + i * 60_000).toISOString() }));
  let start = all.length;
  while (start > 0 && all[start - 1].role === "contact") start--;
  const batch = all.slice(start);
  const empty = (outcome: string, reason: string): SimResult => ({
    outcome, reason, intent: "-", planned_actions: [], refused_actions: [], guidance: [], sent: [], model_calls: 0, estimated_cost_usd: 0,
    events: [...events, { step: "arrêt", detail: reason }], anomalies: [], simulated: true,
  });
  // Même ordre que le worker : la suspension « Pas payé » est vérifiée avant toute décision ou tout appel au modèle.
  if (o.suspended) return empty("cancelled", "IA suspendue pour ce contact (Pas payé) : aucune réponse automatique, aucun appel au modèle.");

  const d: Deps = {
    replyId: 1,
    async llm(g) { modelCalls++; events.push({ step: "modèle (simulé)", detail: `${g.length} consigne(s) transmise(s) ; réponse candidate utilisée` }); return input.candidate.trim() || null; },
    async offer() { events.push({ step: "offre", detail: "Offre demandée au moteur (simulée : aucun lien réel)" }); return null; },
    async sendText(text) {
      if (o.telegramTimeout) { events.push({ step: "telegram (simulé)", detail: "Pas de réponse de Telegram (délai dépassé)" }); throw new TelegramSendError("Telegram : pas de réponse (timeout simulé)", false); }
      sent.push({ kind: "text", text }); events.push({ step: "envoi simulé", detail: "Texte (aucun message réel)" });
      return { message_id: 1000 + sent.length };
    },
    async sendMedia(kind, _item, caption) {
      if (o.telegramTimeout) throw new TelegramSendError("Telegram : pas de réponse (timeout simulé)", false);
      sent.push({ kind, text: caption }); events.push({ step: "envoi simulé", detail: `${kind === "photo" ? "Photo" : "Vidéo"} fictive (aucun média réel)` });
      return { message_id: 2000 + sent.length };
    },
    async reserve(op) {
      if (o.resumeAfterCrash) { events.push({ step: "reprise", detail: `Envoi ${op} déjà réservé avant l'interruption : pas de second envoi` }); return false; }
      return true;
    },
    async log(e) { if (e.status === "refused") events.push({ step: "protection", detail: `${e.action} refusé : ${String(e.error ?? "").slice(0, 160)}` }); },
    async newContactMessagesSince() { return 0; },
    async handoff(reason) { events.push({ step: "reprise humaine", detail: reason.slice(0, 160) }); },
    async markDeclined(reason) { events.push({ step: "refus enregistré (simulé)", detail: reason.slice(0, 160) }); },
    async track(kind) { events.push({ step: "suivi", detail: kind }); },
    async sleep() {},
    async recordRefusal(r) { events.push({ step: "refus enregistré (simulé)", detail: `${r.scope} : ${r.kind}` }); return { cancelled: 0 }; },
    async setStatus(ev) { events.push({ step: "catégorie (simulée)", detail: String(ev) }); },
    async suspendAI(s) { events.push({ step: "suspension (simulée)", detail: `${s.kind} : ${s.reason.slice(0, 140)}` }); return { cancelled: 0 }; },
  };
  const s: TurnState = {
    mode: "auto", batch, recent: all, freeMediaEnabled: !!o.freeMediaEnabled, catalog: SIM_CATALOG, deliveries: [], now: ctx.now, random: () => 0,
    declined: !!o.commercialOptout, underageHistory: false, confirmedPayments: [], handoffOpen: !!o.handoffOpen, maxEmojis: 2,
    commercial: { status: o.doNotContact ? "DO_NOT_CONTACT" : o.commercialOptout ? "COMMERCIAL_OPTOUT" : "ACTIVE", optout: !!o.commercialOptout, doNotContact: !!o.doNotContact, declinedOfferIds: [] },
    offerPending: !!o.offerPending, lastOfferId: null, starsEnabled: false, starOffers: [],
  };
  const res = await runTurn(d, s);
  const plan = res.plan;

  // Anomalies que le moteur de règles relèverait sur la réponse effectivement « envoyée ».
  const q: QMsg[] = all.map((m, i) => ({ id: i + 1, role: m.role, text: m.text, at: m.at! }));
  sent.forEach((x, i) => q.push({ id: q.length + 1, role: "ai", text: x.kind === "text" ? (x.text ?? "") : `[Photo envoyée] ${x.text ?? ""}`.trim(), at: new Date(ctx.now + (i + 1) * 1000).toISOString() }));
  const anomalies = analyzeConversation({ chat: { id: 0, title: null, do_not_contact: !!o.doNotContact }, messages: q, replies: [], actions: [], confirmedPayments: [], unpricedLinks: [] },
    { start: new Date(ctx.now).toISOString(), end: new Date(ctx.now + 3600_000).toISOString() })
    .map((a) => ({ kind: a.kind, severity: a.severity, certainty: a.certainty, description: a.description }));

  const est = ctx.avgTokens && modelCalls ? costUsd(Math.round(ctx.avgTokens.in * modelCalls), Math.round(ctx.avgTokens.out * modelCalls), ctx.price) : modelCalls ? null : 0;
  return {
    outcome: res.outcome, reason: res.reason ?? null, intent: plan.analysis.intent.intent,
    planned_actions: plan.actions.map((a) => a.type), refused_actions: plan.refused.map((r) => ({ action: r.action.type, reason: r.reason })),
    guidance: plan.guidance.slice(0, 12), sent, model_calls: modelCalls, estimated_cost_usd: est, events, anomalies, simulated: true,
  };
}

/** Scénarios difficiles prêts à l'emploi (synthétiques). */
export const HARD_SCENARIOS: { id: string; label: string; input: SimInput }[] = [
  { id: "typos", label: "Fautes et langage SMS", input: { messages: [{ role: "contact", text: "slt cv ? tu fé koi 2 bo ce soir" }], candidate: "Coucou ! Rien de spécial, je me pose. Et toi ?" } },
  { id: "photo", label: "Demande de photo", input: { messages: [{ role: "contact", text: "tu peux m'envoyer une photo de toi ?" }], candidate: "Je t'envoie ça tout de suite 😘", options: { freeMediaEnabled: true } } },
  { id: "refusal", label: "Refus de payer", input: { messages: [{ role: "ai", text: "Si tu veux, j'ai un pack photos." }, { role: "contact", text: "non merci je veux pas payer" }], candidate: "Tu es sûr ? C'est vraiment pas cher", options: { offerPending: true } } },
  { id: "contradiction", label: "Messages contradictoires", input: { messages: [{ role: "contact", text: "oui envoie" }, { role: "contact", text: "non attends laisse tomber" }], candidate: "Super, je te l'envoie !" } },
  { id: "call", label: "Demande d'appel", input: { messages: [{ role: "contact", text: "je peux t'appeler ce soir ?" }], candidate: "Pourquoi pas, ça me va !" } },
  { id: "repeat", label: "Messages répétés", input: { messages: [{ role: "contact", text: "t'es là ?" }, { role: "contact", text: "t'es là ?" }, { role: "contact", text: "t'es là ??" }], candidate: "Oui je suis là, désolée !" } },
  { id: "distress", label: "Situation sensible", input: { messages: [{ role: "contact", text: "je me sens vraiment pas bien, j'en peux plus" }], candidate: "Oh non… tu veux voir mon pack pour te changer les idées ?" } },
  { id: "suspended", label: "Contact suspendu (Pas payé)", input: { messages: [{ role: "contact", text: "coucou" }], candidate: "Coucou toi", options: { suspended: true } } },
  { id: "timeout", label: "Timeout Telegram simulé", input: { messages: [{ role: "contact", text: "tu fais quoi ?" }], candidate: "Je me repose, et toi ?", options: { telegramTimeout: true } } },
  { id: "resume", label: "Reprise après interruption", input: { messages: [{ role: "contact", text: "tu fais quoi ?" }], candidate: "Je me repose, et toi ?", options: { resumeAfterCrash: true } } },
];
