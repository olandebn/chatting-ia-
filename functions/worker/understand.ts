// Relais IA V4 — compréhension des messages entrants (pur, sans réseau).
// - Normalise le français approximatif / SMS (« tu peu menvoyé une foto stp » → « tu peux m'envoyer une photo s'il te plaît »).
// - Regroupe les messages successifs et s'appuie sur le contexte récent (« oui vas-y » après une proposition de photo).
// - Détecte en priorité les situations sensibles (menace, vengeance, violence, harcèlement, détresse, automutilation, minorité).
// - Ne déduit JAMAIS un pouvoir d'achat d'une nationalité, d'un pays ou d'une origine : ces informations ne sont pas lues.
import { classifyIntent, type IntentResult } from "./v4.ts";

const UB = String.raw`(?:(?<![\p{L}\p{N}])(?=[\p{L}\p{N}])|(?<=[\p{L}\p{N}])(?![\p{L}\p{N}]))`;
const re = (r: RegExp) => new RegExp(r.source.replaceAll(String.raw`\b`, UB), "iu");

// Remplacements mot à mot (après mise en minuscules). L'ordre compte : expressions d'abord.
const PHRASES: [RegExp, string][] = [
  [/\bs['’]?te? ?pl[ae]i?[st]?\b|\bstp\b|\bsvp\b|\bsil te plait\b/g, "s'il te plaît"],
  [/\bc ?koi\b|\bc ?quoi\b/g, "c'est quoi"],
  [/\bc ?combien\b|\bcb\b|\bcmb\b|\bcombi[e]?n\b/g, "combien"],
  [/\bm['’ ]?envoi[esz]?\b|\bmenvoi[esz]?\b|\bmenvoy[eé]r?\b|\bm['’ ]?envoy[eé]r?\b/g, "m'envoyer"],
  [/\bt['’ ]?envoi[esz]?\b|\btenvoi[esz]?\b/g, "t'envoie"],
  [/\benvoi[sz]?\b|\banvoi[esz]?\b|\benvoy\b/g, "envoie"],
  [/\bj['’ ]?ve[uü]x?\b|\bjveu[xt]?\b|\bjvx\b|\bje ve[uü]?[xt]?\b/g, "je veux"],
  [/\bje peu[xt]?\b|\bjpeu[xt]?\b/g, "je peux"],
  [/\btu peu[xt]?\b|\btu pe\b/g, "tu peux"],
  [/\bta\b(?= (?:une?|des|d['’]autres?|pas|encore))/g, "t'as"],
  [/\bt[eé]\b(?= (?:o[uù]|ou|dispo|l[aà]|belle|r[eé]elle?))/g, "t'es"],
  [/\bkoi\b/g, "quoi"], [/\bpk\b|\bpq\b|\bpourkoi\b/g, "pourquoi"], [/\bkan\b|\bqd\b/g, "quand"],
  [/\bslt\b|\bsalu\b|\bsa+lu+t+\b/g, "salut"], [/\bcc\b|\bcoucou+\b/g, "coucou"], [/\bbjr\b|\bbjour\b/g, "bonjour"],
  [/\bfotos?\b|\bphotau?s?\b|\bphots?\b|\bfoto\b|\btofs?\b|\btoffs?\b|\bpicts?\b/g, "photo"],
  [/\bselfi[eé]?s?\b/g, "selfie"], [/\bvids?\b|\bvideos?\b|\bvid[eé]au?s?\b/g, "vidéo"],
  [/\bwh?atsa?p+s?\b|\bwatsap+\b|\bwtsp\b|\bwsp\b/g, "whatsapp"],
  [/\bnum[eé]?r?o?\b(?! de)/g, "numéro"], [/\bmtn\b|\bmaint\b/g, "maintenant"], [/\bdsl\b/g, "désolé"],
  [/\bprivee?s?\b|\bpriv[eé]e?s?\b/g, "privée"], [/\bgratos\b|\bgratuit[es]*\b/g, "gratuite"],
];

export function normalizeFr(input: string): string {
  let t = ` ${String(input || "").toLowerCase().normalize("NFC")} `;
  t = t.replace(/[’`]/g, "'").replace(/(.)\1{3,}/g, "$1$1"); // « ouiiiii » → « ouii »
  for (const [r, rep] of PHRASES) t = t.replace(new RegExp(r.source.replaceAll(String.raw`\b`, UB), "giu"), rep);
  return t.replace(/\s+/g, " ").trim();
}

// ---------- Situations sensibles (prioritaires sur tout le reste) ----------
export type SafetyCategory = "self_harm" | "distress" | "violence" | "revenge" | "threat" | "harassment" | "minor";
export type Safety = { level: "none" | "concern" | "high"; categories: SafetyCategory[]; signals: string[] };

const SAFETY: { cat: SafetyCategory; level: "concern" | "high"; re: RegExp }[] = [
  { cat: "self_harm", level: "high", re: re(/\b(envie (?:de (?:mourir|crever|en finir)|d['’]en finir)|je veux (?:mourir|en finir|me tuer|crever)|me suicider|suicide|me tuer|m['’]?ouvrir les veines|me scarifi|me faire du mal|plus envie de vivre|mettre fin [àa] mes jours|en finir avec (?:la vie|tout))\b/) },
  { cat: "revenge", level: "high", re: re(/\b(me venger|vengeance|je vais (?:lui|leur) faire payer|il va (?:me )?le payer|elle va (?:me )?le payer|ils vont (?:me )?le payer)\b/) },
  { cat: "violence", level: "high", re: re(/\b(je vais (?:le |la |les |te )?(?:tuer|buter|planter|frapper|d[ée]foncer|massacrer|cogner|br[uû]ler)|(?:le |la |les )(?:tuer|buter|planter)|prendre (?:une|mon) (?:arme|couteau|flingue)|j['’]?ai (?:un|une) (?:arme|couteau|flingue|pistolet)|casser la gueule|d[ée]foncer (?:sa|la) gueule)\b/) },
  { cat: "threat", level: "high", re: re(/\b(je sais o[uù] tu (?:habites|vis)|je vais te (?:retrouver|tuer|faire du mal|frapper)|tu vas (?:le )?regretter|fais gaffe [àa] toi|je vais publier tes photos|je vais (?:tout )?balancer)\b/) },
  { cat: "harassment", level: "concern", re: re(/\b(me harc[eè]le|harc[eè]lement|il me suit partout|elle me suit partout|il me menace|elle me menace|on me menace|me fait chanter|chantage)\b/) },
  { cat: "minor", level: "high", re: re(/\b(j['’]?ai (?:1[0-7]|[5-9]) ?ans(?! d)|je suis mineure?|pas (?:encore )?majeure?|au coll[eè]ge|en (?:3[eè]me|4[eè]me|5[eè]me|6[eè]me|seconde)|moins de 18 ans|i(?:['’]?m| am) (?:1[0-7])\b)\b/) },
  { cat: "distress", level: "concern", re: re(/\b(je (?:vais|me sens) (?:pas bien|tr[eè]s mal|mal)|je suis (?:d[ée]prim[ée]|au bout|[àa] bout)|d[ée]pression|j['’]?en peux plus|personne ne m['’]?aime|je pleure(?! de rire))\b/) },
];

export function detectSafety(text: string): Safety {
  const t = normalizeFr(text);
  const cats = new Set<SafetyCategory>(); const signals: string[] = []; let level: Safety["level"] = "none";
  for (const s of SAFETY) {
    const m = t.match(s.re);
    if (m) {
      cats.add(s.cat); signals.push(`${s.cat}:${m[0].slice(0, 40)}`);
      if (s.level === "high") level = "high"; else if (level === "none") level = "concern";
    }
  }
  return { level, categories: [...cats], signals };
}

// ---------- Analyse d'un lot de messages ----------
export type Msg = { role: "contact" | "ai" | "owner"; text: string; at?: string };
export type Analysis = {
  text: string;            // lot regroupé, normalisé
  raw: string;             // lot regroupé, tel quel
  intent: IntentResult;
  media: "photo" | "video" | null; // demande explicite d'un média
  sameAgain: boolean;      // « renvoie la même » : répétition explicitement demandée
  moreMedia: boolean;      // « une autre », « encore »
  whatsapp: boolean;       // demande de passer sur une autre messagerie / numéro
  meeting: boolean;        // demande de rencontre physique
  directQuestion: boolean;
  acceptsProposal: boolean; // « oui / vas-y » en réponse à une proposition récente
  ambiguous: boolean;
  clarification: string | null;
  safety: Safety;
};

const MEDIA_PHOTO = re(/\b(photo|selfie|image|pic|picture|montre[- ]?moi|te voir|ta t[eê]te|ton visage|[àa] quoi tu ressembles)\b/);
const MEDIA_VIDEO = re(/\b(vid[ée]o|video|appel vid[ée]o|facetime)\b/);
const ASK_VERB = re(/\b(envoie|renvoie|m'envoyer|montre|je veux|je voudrais|tu peux|tu as|donne|file|fais voir|t'as|j'aimerais|tu m'en)\b/);
const MORE = re(/\b(une autre|encore une|d'autres|encore|plus de photo|une deuxi[eè]me|une 2e|une nouvelle|re ?une)\b/);
const SAME = re(/\b(renvoie(?:[- ]la)?(?: moi)? la m[eê]me|la m[eê]me photo|la photo de tout [àa] l'heure|renvoie[- ]la)\b/);
const WHATSAPP = re(/\b(whatsapp|snap|snapchat|messenger|signal|ton num[ée]ro|ton numero|ton 06|ton 07|ton tel|ton t[ée]l[ée]phone|ton mail|ton e-?mail|ajoute[- ]moi)\b/);
const MEETING = re(/\b(se voir|on se voit|se rencontrer|on se rencontre|rencontrer|te rencontrer|venir chez (?:toi|moi)|viens chez moi|je viens chez toi|rendez[- ]vous|rdv|boire un verre|un caf[ée] ensemble|irl|o[uù] tu habites|tu habites o[uù]|ton adresse|en personne)\b/);
const YES = re(/^(?:oui+|ouais|ouep|yes|yep|ok|okay|d'accord|vas[- ]y|go|envoie|carr[ée]ment|grave|bien s[uû]r|avec plaisir|je veux bien|volontiers)\b/);
const VAGUE_ONLY = re(/^(?:envoie|m'envoyer|tu m'envoies|montre|tu peux|t'envoie|alors|et alors|donc|bah|ben|hein|quoi|ok et|et)\s*\??\s*$/);

export function analyzeBatch(batch: Msg[], recent: Msg[] = []): Analysis {
  const raw = batch.filter((m) => m.role === "contact").map((m) => String(m.text || "").trim())
    .filter((t) => t && !/^\[(?:photo|vid[ée]o|message vocal|sticker[^\]]*|fichier|audio|position|message|vid[ée]o ronde)\]$/i.test(t)).join("\n");
  const text = normalizeFr(raw);
  const isFirst = !recent.some((m) => m.role !== "contact");
  const intent = classifyIntent(text, { isFirstMessage: isFirst });
  const safety = detectSafety(raw);
  const lastOut = [...recent].reverse().find((m) => m.role !== "contact");
  const lastOutText = normalizeFr(lastOut?.text ?? "");
  const proposalPhoto = /\b(photo|aper[çc]u|selfie)\b.*\?|\btu veux (?:que je|une|voir)/iu.test(lastOutText);

  let media: Analysis["media"] = null;
  if (MEDIA_VIDEO.test(text)) media = "video";
  else if (MEDIA_PHOTO.test(text) && (ASK_VERB.test(text) || /\?/.test(text) || MORE.test(text) || /^(?:une )?photo\b/iu.test(text))) media = "photo";
  const acceptsProposal = YES.test(text.trim()) && proposalPhoto;
  if (!media && acceptsProposal) media = "photo";

  const vague = VAGUE_ONLY.test(text.trim());
  // Ambiguïté : verbe sans objet, sans contexte récent pour lever le doute.
  const ambiguous = !media && vague && !proposalPhoto;
  const clarification = ambiguous ? pickClarification(text, recent) : null;

  return {
    text, raw, intent, media,
    sameAgain: SAME.test(text),
    moreMedia: MORE.test(text),
    whatsapp: WHATSAPP.test(text),
    meeting: MEETING.test(text),
    directQuestion: /\?/.test(raw) || re(/^(?:est-ce que|tu|t'es|c'est|comment|pourquoi|quand|o[uù]|qui|quel|quelle|combien)\b/).test(text),
    acceptsProposal, ambiguous, clarification, safety,
  };
}

const CLARIFY = ["Tu parles de quoi exactement ?", "Tu veux dire une photo ?", "C'est-à-dire ? Je veux être sûre de bien comprendre.", "Précise-moi un peu, tu penses à quoi ?"];
function pickClarification(text: string, recent: Msg[]): string {
  const used = new Set(recent.filter((m) => m.role === "ai").map((m) => m.text.trim()));
  const pref = /envoie|m'envoyer|montre/.test(text) ? [CLARIFY[1], CLARIFY[0], CLARIFY[3]] : [CLARIFY[0], CLARIFY[2], CLARIFY[3]];
  return pref.find((c) => !used.has(c)) ?? pref[0];
}
