// Relais IA V6 — mémoire structurée par contact (pure, déterministe, sans appel IA).
// Stockée dans la table existante contact_memory (facts jsonb, topics text[], summary) : aucune migration.
//
// Principes :
// • Seuls des faits utiles à la conversation, déduits de ce que la personne a écrit ou de preuves système.
// • Minimisation : jamais de numéro, d'e-mail, d'adresse, d'âge, de santé, de préférences intimes ni de texte libre recopié.
// • Expiration : chaque entrée porte sa date ; les données personnelles expirent après 30 jours sans être revues,
//   les « sujets à ne plus aborder » après 90 jours, une demande en attente après 48 h.
// • La mémoire n'autorise jamais une action : elle informe le modèle. Les preuves (envois, paiements) restent système.
import { detectRefusal } from "./commercial.ts";
import { conversationFacts } from "./truth.ts";
import { analyzeBatch, detectLang, type Lang, type Msg, type PhotoSpec } from "./understand.ts";

export type MemEntry<T = string> = { value: T; at: string };
export type AvoidTopic = "do_not_contact" | "commercial_refusal" | "offer_refused" | "call_asked" | "meeting_asked" | "other_app_asked";
export type ContactMemory = {
  v: 1;
  facts: { name?: MemEntry; lang?: MemEntry<Lang> };          // faits confirmés par la personne elle-même
  preferences: MemEntry[];                                      // préférences de forme exprimées (court, sans emoji…)
  pending: { kind: "photo"; spec: PhotoSpec[]; at: string } | null; // demande non satisfaite (preuve : aucun envoi depuis)
  errors: MemEntry[];                                           // erreurs passées reconnues (photo annoncée jamais partie…)
  uncertain: MemEntry[];                                        // informations peu sûres : à confirmer, jamais affirmées
  avoid: MemEntry<AvoidTopic>[];                                // sujets à ne plus aborder
};

export const TTL_DAYS = { personal: 30, avoid: 90, pendingHours: 48, errors: 14 };
const DAY = 864e5;

export function emptyMemory(): ContactMemory {
  return { v: 1, facts: {}, preferences: [], pending: null, errors: [], uncertain: [], avoid: [] };
}

/** Lecture tolérante d'une ligne contact_memory.facts (ancienne, vide ou corrompue → mémoire vide). */
export function parseMemory(raw: unknown): ContactMemory {
  const m = emptyMemory();
  if (!raw || typeof raw !== "object" || (raw as any).v !== 1) return m;
  const r = raw as any;
  const entry = (e: any) => e && typeof e.value === "string" && typeof e.at === "string" && !Number.isNaN(Date.parse(e.at)) ? { value: e.value.slice(0, 60), at: e.at } : null;
  const list = (a: any) => (Array.isArray(a) ? a.map(entry).filter(Boolean).slice(0, 12) : []) as MemEntry[];
  const name = entry(r.facts?.name), lang = entry(r.facts?.lang);
  if (name && isSafeName(name.value)) m.facts.name = name;
  if (lang && ["fr", "en", "it", "es"].includes(lang.value)) m.facts.lang = lang as MemEntry<Lang>;
  m.preferences = list(r.preferences).filter((p) => PREF_VALUES.includes(p.value));
  m.errors = list(r.errors).filter((p) => ERROR_VALUES.includes(p.value));
  m.uncertain = list(r.uncertain).filter((p) => isSafeName(p.value.replace(/^prénom\?\s*/u, "")));
  m.avoid = list(r.avoid).filter((p) => AVOID_VALUES.includes(p.value as AvoidTopic)) as MemEntry<AvoidTopic>[];
  if (r.pending?.kind === "photo" && typeof r.pending.at === "string" && Array.isArray(r.pending.spec)) m.pending = { kind: "photo", spec: r.pending.spec.filter((s: unknown) => typeof s === "string").slice(0, 4), at: r.pending.at };
  return m;
}

// ---------- Prénom : seulement quand la personne le donne elle-même ----------
const NAME_RE = /(?:je m['’]appelle|mon (?:pr[ée]nom|petit nom) (?:c['’]est|est)|moi c['’]est|tu peux m['’]appeler|appelle[- ]moi|my name is|call me|mi chiamo|me llamo)\s+([\p{Lu}\p{Ll}][\p{L}'’-]{1,19})/u;
// « je m'appelle X » est une déclaration ; « moi c'est X », « tu peux m'appeler X » restent à confirmer (surnom, plaisanterie).
const STRONG_NAME = /(?:je m['’]appelle|mon pr[ée]nom (?:c['’]est|est)|my name is|mi chiamo|me llamo)\s/iu;
// Mots courants pris à tort pour un prénom (« moi c'est pareil », « tu peux m'appeler ce soir »).
const NOT_NAMES = new Set(["pareil", "comme", "ça", "ca", "pas", "rien", "tout", "toi", "moi", "le", "la", "les", "un", "une", "ce", "cette", "demain", "maintenant", "quand", "bb", "bébé", "bebe", "mon", "ma", "chéri", "cheri", "chérie", "amour", "juste", "vraiment", "trop", "très", "tres", "bien", "nul", "sur", "par", "ici", "là", "la-bas", "quoi", "qui", "ton", "ta", "vous", "the", "a", "not", "your", "baby", "honey", "si", "non", "oui", "ok", "un peu", "fatigué", "fatigue", "seul", "seule", "content", "triste", "occupé", "occupe", "libre"]);
export function isSafeName(v: string): boolean {
  return /^[\p{L}'’-]{2,20}$/u.test(v) && !NOT_NAMES.has(v.toLowerCase());
}
export function extractName(text: string): string | null {
  const m = String(text || "").match(NAME_RE);
  if (!m) return null;
  const v = m[1].replace(/[’]/g, "'");
  if (!isSafeName(v)) return null;
  return v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
}

// ---------- Préférences de forme (aucune préférence intime n'est mémorisée) ----------
const PREF_VALUES = ["réponses courtes", "peu d'emojis", "vouvoiement"];
const PREFS: [RegExp, string][] = [
  [/\b(?:trop long|fais (?:plus )?court|r[ée]ponds? (?:plus )?court|moins long|des messages courts)\b/iu, "réponses courtes"],
  [/\b(?:(?:arr[êe]te|stop|moins) (?:les |d['’]|de )?(?:emojis?|smileys?|[ée]motic[ôo]nes?)|pas d['’](?:emojis?|smileys?))\b/iu, "peu d'emojis"],
  [/\b(?:vouvoie[- ]moi|on se vouvoie|vous pouvez me vouvoyer)\b/iu, "vouvoiement"],
];
const ERROR_VALUES = ["photo annoncée mais jamais partie", "a signalé ne pas avoir reçu une photo"];
const AVOID_VALUES: AvoidTopic[] = ["do_not_contact", "commercial_refusal", "offer_refused", "call_asked", "meeting_asked", "other_app_asked"];

function upsertEntry<T extends string>(list: MemEntry<T>[], value: T, at: string): MemEntry<T>[] {
  const rest = list.filter((e) => e.value !== value);
  return [...rest, { value, at }].sort((a, b) => a.at.localeCompare(b.at)).slice(-12);
}
const later = (a: string, b: string) => (a > b ? a : b);

/** Nouvel état de mémoire après lecture de l'historique récent (déterministe, idempotent). */
export function updateMemory(prev: ContactMemory, recent: Msg[], now: number = Date.now()): ContactMemory {
  const m: ContactMemory = JSON.parse(JSON.stringify(prev));
  const nowIso = new Date(now).toISOString();
  let lastOut: Msg | null = null;
  const langVotes: Lang[] = [];
  for (const msg of recent) {
    if (msg.role !== "contact") { lastOut = msg; continue; }
    const text = String(msg.text ?? "");
    if (/^\[[^\]]+\]$/.test(text.trim())) continue;
    const at = msg.at ?? nowIso;
    const name = extractName(text);
    if (name) {
      // Un prénom donné une seule fois reste « à confirmer » tant qu'il n'a pas été redit ou confirmé.
      const known = m.facts.name?.value === name || m.uncertain.some((u) => u.value === `prénom? ${name}`);
      if (known) { m.facts.name = { value: name, at: later(m.facts.name?.at ?? at, at) }; m.uncertain = m.uncertain.filter((u) => !u.value.startsWith("prénom?")); }
      else if (STRONG_NAME.test(text)) m.facts.name = { value: name, at };
      else m.uncertain = upsertEntry(m.uncertain.filter((u) => !u.value.startsWith("prénom?")), `prénom? ${name}`, at);
    }
    const lang = detectLang(text);
    if (text.trim().length >= 8) langVotes.push(lang);
    for (const [re, v] of PREFS) if (re.test(text)) m.preferences = upsertEntry(m.preferences, v, at);
    const r = detectRefusal(text, false);
    if (r?.scope === "all") m.avoid = upsertEntry(m.avoid, "do_not_contact", at);
    else if (r?.scope === "commercial") m.avoid = upsertEntry(m.avoid, "commercial_refusal", at);
    else if (r?.scope === "offer") m.avoid = upsertEntry(m.avoid, "offer_refused", at);
    const a = analyzeBatch([msg], lastOut ? [lastOut, msg] : [msg]);
    if (a.call) m.avoid = upsertEntry(m.avoid, "call_asked", at);
    if (a.meeting) m.avoid = upsertEntry(m.avoid, "meeting_asked", at);
    if (a.whatsapp) m.avoid = upsertEntry(m.avoid, "other_app_asked", at);
  }
  // Langue : retenue seulement si les 3 derniers messages significatifs concordent (sinon : pas d'affirmation).
  const last3 = langVotes.slice(-3);
  if (last3.length >= 2 && last3.every((l) => l === last3[0])) m.facts.lang = { value: last3[0], at: nowIso };

  // Demande en attente et erreurs : recalculées sur les preuves système (aucun envoi depuis la demande).
  const facts = conversationFacts(recent);
  if (facts.pendingRequest) m.pending = { kind: "photo", spec: facts.pendingRequest.spec, at: facts.pendingRequest.at ?? nowIso };
  else if (recent.length) m.pending = null; // historique disponible sans demande en attente : la demande est réglée
  if (facts.falseClaims > 0) m.errors = upsertEntry(m.errors, "photo annoncée mais jamais partie", nowIso);
  if (facts.nonReceiptCount > 0) m.errors = upsertEntry(m.errors, "a signalé ne pas avoir reçu une photo", nowIso);
  if (facts.hadRealMedia && facts.nonReceiptCount === 0 && facts.falseClaims === 0) m.errors = []; // un vrai envoi reçu solde les erreurs
  return expireMemory(m, now);
}

/** Retire ce qui a expiré. */
export function expireMemory(m: ContactMemory, now: number = Date.now()): ContactMemory {
  const fresh = (at: string, days: number) => now - Date.parse(at) <= days * DAY;
  const out: ContactMemory = { ...m, facts: { ...m.facts } };
  if (out.facts.name && !fresh(out.facts.name.at, TTL_DAYS.personal)) delete out.facts.name;
  if (out.facts.lang && !fresh(out.facts.lang.at, TTL_DAYS.personal)) delete out.facts.lang;
  out.preferences = m.preferences.filter((e) => fresh(e.at, TTL_DAYS.personal));
  out.uncertain = m.uncertain.filter((e) => fresh(e.at, TTL_DAYS.personal));
  out.errors = m.errors.filter((e) => fresh(e.at, TTL_DAYS.errors));
  out.avoid = m.avoid.filter((e) => fresh(e.at, TTL_DAYS.avoid));
  if (out.pending && now - Date.parse(out.pending.at) > TTL_DAYS.pendingHours * 3600_000) out.pending = null;
  return out;
}

const LANG_NAME: Record<Lang, string> = { fr: "français", en: "anglais", it: "italien", es: "espagnol" };
const SPEC_TXT: Record<string, string> = { front: "de face", back: "de dos", selfie: "en selfie", mirror: "dans le miroir", face: "du visage", outfit: "de la tenue", lingerie: "de ce genre", feet: "de ce genre" };
const AVOID_TXT: Record<AvoidTopic, string> = {
  do_not_contact: "a demandé à ne plus être contacté : ne relance jamais, réponds seulement s'il écrit",
  commercial_refusal: "a refusé d'acheter : ne parle plus d'offre, de prix ni de contenu payant sauf nouvelle demande explicite",
  offer_refused: "a refusé une offre : ne la repropose pas",
  call_asked: "a déjà demandé un appel : tu n'appelles pas, ne promets ni ne propose d'appel",
  meeting_asked: "a déjà demandé une rencontre : les échanges restent en ligne, sans rendez-vous",
  other_app_asked: "a déjà demandé une autre messagerie ou un numéro : tu restes sur Telegram",
};
const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short", timeZone: "Europe/Paris" });

/** Lignes ajoutées au prompt système : courtes, factuelles, sans rien autoriser. */
export function memoryPromptLines(m: ContactMemory): string[] {
  const l: string[] = [];
  if (m.facts.name) l.push(`Prénom qu'il t'a donné : ${m.facts.name.value} (utilise-le rarement, naturellement).`);
  if (m.uncertain.length) l.push(`Incertain, ne l'affirme pas : ${m.uncertain.map((u) => u.value).join(", ")}.`);
  if (m.facts.lang && m.facts.lang.value !== "fr") l.push(`Il écrit en ${LANG_NAME[m.facts.lang.value]} : réponds en ${LANG_NAME[m.facts.lang.value]}.`);
  for (const p of m.preferences) l.push(`Préférence exprimée : ${p.value}.`);
  if (m.pending) l.push(`Il a demandé une photo${m.pending.spec.length ? ` ${m.pending.spec.map((s) => SPEC_TXT[s] ?? s).join(", ")}` : ""} (le ${fmtDay(m.pending.at)}) qui n'est jamais partie : ne dis pas qu'elle est partie, ne la promets pas.`);
  for (const e of m.errors) l.push(`Erreur passée (${fmtDay(e.at)}) : ${e.value}. Ne la répète pas, ne la nie pas.`);
  for (const a of m.avoid) l.push(`Sujet clos (${fmtDay(a.at)}) : ${AVOID_TXT[a.value]}.`);
  return l.length ? ["Mémoire de ce contact (faits vérifiés, à utiliser discrètement, jamais à réciter) :", ...l.map((x) => `- ${x}`)] : [];
}

/** Résumé lisible pour la fiche contact du tableau de bord (contact_memory.summary). */
export function memorySummary(m: ContactMemory): string {
  const parts: string[] = [];
  if (m.facts.name) parts.push(`Prénom : ${m.facts.name.value}`);
  if (m.facts.lang && m.facts.lang.value !== "fr") parts.push(`Langue : ${LANG_NAME[m.facts.lang.value]}`);
  if (m.preferences.length) parts.push(`Préférences : ${m.preferences.map((p) => p.value).join(", ")}`);
  if (m.pending) parts.push("Photo demandée, pas encore envoyée");
  if (m.errors.length) parts.push(`Erreurs : ${m.errors.map((e) => e.value).join(" ; ")}`);
  if (m.avoid.length) parts.push(`À ne plus aborder : ${m.avoid.map((a) => ({ do_not_contact: "relances", commercial_refusal: "achats", offer_refused: "offre refusée", call_asked: "appels", meeting_asked: "rencontres", other_app_asked: "autres messageries" })[a.value]).join(", ")}`);
  return parts.join(" · ").slice(0, 500);
}

/** Ligne à écrire dans contact_memory (même forme que la table, aucune migration). */
export function memoryRow(chatId: number, userId: string, m: ContactMemory): { chat_id: number; user_id: string; facts: ContactMemory; topics: string[]; summary: string; updated_at: string } {
  return { chat_id: chatId, user_id: userId, facts: m, topics: m.avoid.map((a) => a.value), summary: memorySummary(m), updated_at: new Date().toISOString() };
}

export function sameMemory(a: ContactMemory, b: ContactMemory): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}