// Relais IA V5 — vérité de la conversation (pur, testable).
// Le modèle ne voit que du texte : s'il a écrit « voilà » sans qu'aucune photo parte, il finit par y croire.
// Ce module reconstruit les FAITS à partir de l'historique (envois réellement confirmés, demandes non satisfaites,
// « je n'ai rien reçu », annonces fausses) et choisit un média qui correspond vraiment à la demande.
import { UB } from "./wordboundary.ts";
import { isSystemFallback, type MediaItem, photoClaimKinds, voiceClaim } from "./actions.ts";
import { analyzeBatch, type Msg, type PhotoSpec, SPEC_RE } from "./understand.ts";
import { isShortReply } from "./v4.ts";

// Un média réellement parti : enregistré par le système (« [Photo envoyée] légende ») ou envoyé à la main par le propriétaire (« [photo] »).
// Un « [photo] » écrit par l'IA n'est JAMAIS un vrai média.
const SYSTEM_MEDIA = /^\[(?:Photo envoyée|Vidéo envoyée|Aperçu envoyé|Média payant envoyé|Média payant livré[^\]]*)\]/u;
const OWNER_MEDIA = /^\[(?:photo|vid[ée]o|vid[ée]o ronde)\]$/iu;
export function isRealMedia(m: Msg): boolean {
  const t = String(m.text ?? "").trim();
  return (m.role === "ai" && SYSTEM_MEDIA.test(t)) || (m.role === "owner" && (SYSTEM_MEDIA.test(t) || OWNER_MEDIA.test(t)));
}
/** Message de l'IA qui annonce ou promet une photo sans en être une (« voilà », « je te la renvoie »…). */
export function isFalsePhotoClaim(m: Msg, hadRealMedia = false): boolean {
  if (m.role !== "ai" || isRealMedia(m)) return false;
  const t = String(m.text ?? "");
  if (isSystemFallback(t)) return false;
  if (voiceClaim(t, false)) return false; // « Tiens 🎤 » annonce un vocal, pas une photo (signalé à part)
  // Sans contexte : formules explicites (« je te l'ai envoyée », « voici la photo »), promesses (« je te la renvoie »),
  // et « voilà », « tiens » seulement quand c'est tout le message (« voila 🤭 »).
  const strict = photoClaimKinds(t, false);
  const contextual = photoClaimKinds(t, true);
  // « j'espère que mon aperçu t'a plu » n'est faux que si aucun média n'est jamais réellement parti.
  const strictReal = hadRealMedia ? strict.filter((k) => k !== "preview_referenced") : strict;
  const ctxReal = hadRealMedia ? contextual.filter((k) => k !== "preview_referenced") : contextual;
  return strictReal.length > 0 || ctxReal.includes("photo_promise") || (t.trim().length <= 40 && ctxReal.length > 0);
}

export type Facts = {
  lastRealMediaAt: string | null;      // dernier média réellement parti (système ou propriétaire)
  hadRealMedia: boolean;               // un média est réellement parti dans l'historique récent
  pendingRequest: { at: string | null; spec: PhotoSpec[] } | null; // photo demandée, jamais envoyée depuis
  nonReceiptCount: number;             // « je n'ai rien reçu » depuis le dernier vrai envoi (lot courant compris)
  falseClaims: number;                 // annonces/promesses de photo de l'IA sans envoi réel depuis le dernier vrai envoi
  falsePromisesTotal: number;          // idem sur tout l'historique récent (pour l'alerte)
};

export function conversationFacts(recent: Msg[]): Facts {
  const f: Facts = { lastRealMediaAt: null, hadRealMedia: false, pendingRequest: null, nonReceiptCount: 0, falseClaims: 0, falsePromisesTotal: 0 };
  let lastOut: Msg | null = null;
  let hadReal = false; // indépendant de l'horodatage (un message sans « at » reste un vrai envoi)
  for (const m of recent) {
    if (m.role !== "contact") {
      if (isRealMedia(m)) { hadReal = true; f.hadRealMedia = true; f.lastRealMediaAt = m.at ?? null; f.pendingRequest = null; f.nonReceiptCount = 0; f.falseClaims = 0; }
      else if (isFalsePhotoClaim(m, hadReal)) { f.falseClaims++; f.falsePromisesTotal++; }
      lastOut = m;
      continue;
    }
    if (/^\[[^\]]+\]$/.test(m.text.trim())) continue; // média envoyé par le contact : rien à analyser
    const a = analyzeBatch([m], lastOut ? [lastOut, m] : [m]);
    if (a.notReceived) f.nonReceiptCount++;
    if (a.media === "photo" || (a.followUp && f.pendingRequest)) {
      const spec = a.photoSpec.length ? a.photoSpec : f.pendingRequest?.spec ?? [];
      f.pendingRequest = { at: m.at ?? null, spec };
    }
  }
  return f;
}

// ---------- Correspondance entre la demande et le catalogue ----------
// « tenue » est satisfaite par n'importe quelle photo ; les autres précisions (face, dos, miroir, selfie…) exigent
// que la description du média le mentionne. Sans correspondance, on ne remplace pas par une photo sans rapport.
const SOFT: PhotoSpec[] = ["outfit"];
export const SPEC_LABEL: Record<PhotoSpec, string> = {
  front: "de face", back: "de dos", selfie: "en selfie", mirror: "dans le miroir", face: "de mon visage",
  outfit: "de ma tenue", lingerie: "de ce genre", feet: "de ce genre",
};
export function describe(m: MediaItem): string { return `${m.label ?? ""} ${m.caption ?? ""}`.toLowerCase(); }
// Vocabulaire d'une DESCRIPTION de photo (« selfie de face », « devant le miroir », « portrait souriant »),
// distinct de celui d'une demande (« ton visage »). Volontairement strict : « devant le miroir » n'est pas « de face ».
const d = (x: RegExp) => new RegExp(x.source.replaceAll(String.raw`\b`, UB), "iu");
export const DESC_RE: Record<PhotoSpec, RegExp> = {
  front: d(/\b(de face|vue de face|face (?:à|a) l'objectif|face cam[ée]ra)\b/),
  back: d(/\b(de dos|vue de dos|de derri[eè]re|fesses)\b/),
  selfie: d(/\b(selfie|autoportrait)\b/),
  mirror: d(/\b(miroir|glace)\b/),
  face: d(/\b(visage|portrait|gros plan|sourire|souriante?)\b/),
  outfit: d(/\b(tenue|robe|jupe|pyjama|habill[ée]e?|jean|haut|top|pull|t-shirt)\b/),
  lingerie: d(/\b(lingerie|sous[- ]v[eê]tements?|culotte|string|soutien[- ]gorge|nuisette|maillot|bikini)\b/),
  feet: d(/\b(pieds?)\b/),
};
export function matchSpec(items: MediaItem[], spec: PhotoSpec[]): { items: MediaItem[]; unmet: PhotoSpec[] } {
  const strict = spec.filter((s) => !SOFT.includes(s));
  if (!strict.length) return { items, unmet: [] };
  const ok = items.filter((m) => strict.every((s) => DESC_RE[s].test(describe(m)) || SPEC_RE[s].test(describe(m))));
  return { items: ok, unmet: ok.length ? [] : strict };
}

// ---------- Historique transmis au modèle ----------
export const FALSE_CLAIM_NOTE = "[NOTE SYSTÈME : ce message annonçait une photo, mais AUCUNE photo n'est partie.]";
export const FALSE_VOICE_NOTE = "[NOTE SYSTÈME : ce message annonçait un vocal, mais AUCUN vocal n'est parti : tu ne peux pas envoyer de vocal.]";
/** Message de l'IA qui annonce un vocal (aucun vocal ne part jamais). */
export function isFalseVoiceClaim(m: Msg): boolean {
  if (m.role !== "ai" || isRealMedia(m)) return false;
  const t = String(m.text ?? "");
  return !isSystemFallback(t) && voiceClaim(t, false);
}
/** Annote les annonces fausses pour que le modèle ne les prenne pas pour des faits. */
export function annotateForModel(m: Msg, hadRealMedia = false): string {
  if (isFalsePhotoClaim(m, hadRealMedia)) return `${m.text} ${FALSE_CLAIM_NOTE}`;
  return isFalseVoiceClaim(m) ? `${m.text} ${FALSE_VOICE_NOTE}` : m.text;
}

// ---------- Notes internes jamais envoyées ----------
// L'historique transmis au modèle contient des annotations (FALSE_CLAIM_NOTE, marqueurs de média). Le modèle peut les recopier :
// vu en production le 5 déc. 2026 (« … [NOTE SYSTÈME : ce message annonçait une photo, mais AUCUNE photo n'est partie.] »).
const INTERNAL_NOTE = /\s*\[\s*(?:NOTE\s+SYST[ÈEÉ]ME|SYST[ÈEÉ]ME|SYSTEM|NOTE\s+INTERNE)\b[^\]]*(?:\]|$)/giu;
const LEADING_MEDIA_TAG = /^\s*\[(?:Photo envoyée|Vidéo envoyée|Aperçu(?: envoyé)?|Média payant[^\]]*|photo|vid[ée]o(?: ronde)?|message vocal|vocal|audio)\]\s*/iu;
/** Retire d'une réponse du modèle toute note interne et tout marqueur de média recopié. null si plus rien. */
export function stripInternalNotes(text: string | null): string | null {
  if (!text) return text;
  let t = text, prev = "";
  while (t !== prev) { prev = t; t = t.replace(INTERNAL_NOTE, " ").replace(LEADING_MEDIA_TAG, ""); }
  t = t.replace(/[ 	]{2,}/g, " ").trim();
  return t || null;
}

// ---------- Contrôle qualité final ----------
const FILLER = /^(?:dis[- ]m'en (?:un peu )?plus|je t'[ée]coute|ah oui \? raconte|raconte(?:[- ]moi)?)[\s.!?…]*$/iu;
export type FinalCheck = { text: string | null; issues: string[] };
/** Dernière vérification avant envoi : formules creuses sans rapport, répétition exacte d'un message récent. */
export function finalCheck(text: string | null, recentAi: string[]): FinalCheck {
  if (!text) return { text, issues: [] };
  const issues: string[] = [];
  const t = text.trim();
  if (FILLER.test(t.replace(/[’`]/g, "'"))) issues.push("filler");
  // Une formule courte (« oui », « merci », « bonne nuit ») peut être redite : la bloquer ferait taire l'IA.
  if (!isShortReply(t) && recentAi.slice(0, 6).some((x) => x.trim().toLowerCase() === t.toLowerCase())) issues.push("exact_repeat");
  return { text: issues.length ? null : text, issues };
}
