// Relais IA V4 — logique de conversion pure (sans réseau, testable).
// Classification d'intention, contrôle qualité des réponses, décision d'offre, catégorie d'erreur IA.
import { UB } from "./wordboundary.ts";

export type Intent =
  | "first_contact" | "small_talk" | "compliment" | "humor" | "light_flirt"
  | "photo_request" | "video_request" | "exclusive_question" | "price_question"
  | "purchase_intent" | "objection" | "payment_problem" | "purchase_claimed"
  | "complaint" | "offer_declined" | "stop_request";

export type IntentResult = { intent: Intent; confidence: number; signals: string[] };

// Ordre = priorité. Le premier motif fort l'emporte ; les intentions commerciales ne gagnent
// que sur des signaux explicites (en cas de doute : conversation normale).
const RULES: { intent: Intent; re: RegExp; conf: number }[] = [
  { intent: "stop_request", conf: 0.95, re: /\b(arr[eê]te[sz]? (?:de )?m['’]?[ée]crire|ne m['’]?[ée]cri[st] plus|laisse[sz]?[- ]moi tranquille|stop (?:les )?messages?|d[ée]sabonne|unsubscribe|stop messaging|leave me alone)\b/i },
  { intent: "payment_problem", conf: 0.9, re: /\b(paiement (?:est )?(?:refus[ée]|bloqu[ée]|marche pas|ne passe pas|[ée]chou[ée])|carte (?:refus[ée]|bloqu[ée]|ne passe pas)|(?:j['’]?arrive|je n['’]?arrive|j['’]?y arrive) pas [àa] payer|(?:peux|peut) pas payer|(?:le )?lien (?:marche|fonctionne) pas|payment (?:failed|declined)|card declined)\b/i },
  { intent: "purchase_claimed", conf: 0.85, re: /\b(j['’]?ai (?:pay[ée]|achet[ée]|r[ée]gl[ée])|c['’]est pay[ée]|paiement (?:fait|effectu[ée]|envoy[ée])|i (?:have )?paid|just paid|bought it)\b/i },
  { intent: "complaint", conf: 0.85, re: /\b(arnaque|escroc|scam|rembours|pas re[çc]u|rien re[çc]u|j['’]?ai rien eu|vol[ée]? mon argent|refund|didn['’]?t receive)\b/i },
  { intent: "offer_declined", conf: 0.85, re: /\b(non merci|pas int[ée]ress[ée]|j['’]?en veux pas|je ne paie pas|je paie pas|je paye pas|pas de paiement|laisse tomber|no thanks|not interested|trop cher pour moi(?: non)?)\b/i },
  { intent: "objection", conf: 0.75, re: /\b(trop cher|c['’]est cher|pas les moyens|pas d['’]argent|fin du mois|j['’]?h[ée]site|je (?:vais )?r[ée]fl[ée]chi[rs]|plus tard|pas confiance|c['’]est s[ûu]r\s*\?|c['’]est fiable|pourquoi payer|too expensive|maybe later)\b/i },
  { intent: "purchase_intent", conf: 0.9, re: /\b(je (?:veux|voudrais|vais) (?:l['’]?)?(?:acheter|prendre|payer|commander)|(?:envoie|donne|file|passe)[- ]?(?:moi )?(?:le |ton )?lien|comment (?:je )?(?:peux )?(?:payer|acheter|commander|m['’]abonner)|o[uù] (?:je )?(?:peux )?(?:payer|acheter)|je prends|je suis partant pour (?:acheter|payer)|how (?:do i|can i) (?:pay|buy)|send (?:me )?the link|i want to buy)\b/i },
  // « combien » seul n'est pas une question de prix : « vous êtes combien », « combien de temps tu restes » (vu en production :
  // une offre est partie sans demande). Il faut un objet de prix (ça, c'est, pour, la photo, €, stars…) ou « combien ? » seul.
  { intent: "price_question", conf: 0.85, re: /(?:(?:c['’]est|[çc]a fait|(?:^|\s)(?:pour|à|a)) combien(?!\s+(?:de\s|d['’](?!euros?|€)|du\s|des\s))|\bcombien (?:[çc]a|ca\b|c['’]est|pour\b|co[uû]te|vaut|valent|tu (?:prends|demandes|vends|factures)|vous (?:prenez|demandez|vendez)|le |la |les |l['’]|ton |ta |tes |d['’]euros?|d['’]€|de stars|en stars|€|euros?\b)|(?:^|\n)\s*(?:et |mais |ok |alors )?combien\s*[?!.]*\s*(?:$|\n)|\bquel(?:s|le)? (?:est le |sont les )?(?:prix|tarifs?)\b|\bprix\b|\btarifs?\b|[çc]a co[uû]te|\bhow much\b|\bprice\b)/i },
  { intent: "exclusive_question", conf: 0.75, re: /\b(contenus? (?:priv[ée]e?s?|exclusi(?:f|fs|ve|ves)|payant(?:e|s|es)?)|(?:photos?|vid[ée]os?|selfies?|trucs?|choses?|clich[ée]s?) (?:priv[ée]e?s?|payant(?:e|s|es)?|exclusi(?:f|fs|ve|ves))|(?:tu (?:as|vends|proposes)|t['’]?as|vous avez|tu aurais) (?:un |une |des |d['’])?(?:packs?|offres?)|(?:ton|tes) packs?|exclus?\b|priv[ée]e?s?\b.*\b(photos?|contenus?|vid[ée]os?)|onlyfans|mym|t['’]?as (?:un|des) (?:compte|contenus?)|o[uù] (?:je )?peux (?:te )?voir plus|voir (?:la )?suite|plus (?:os[ée]|hot|chaud))\b/i },
  { intent: "video_request", conf: 0.8, re: /\b(vid[ée]os?|video|vid[ée]o ?call|facetime|appel vid[ée]o)\b/i },
  { intent: "photo_request", conf: 0.8, re: /\b(photos?|selfies?|images?|pics?|picture|montre[- ]moi|envoie[- ]moi (?:une|des)|te voir)\b/i },
  { intent: "compliment", conf: 0.7, re: /\b(belle|magnifique|sublime|jolie|canon|sexy|mignonne|charmante|trop bonne|ravissante|gorgeous|beautiful|pretty|cute|hot)\b/i },
  { intent: "light_flirt", conf: 0.6, re: /\b(bisous?|c[aâ]lin|je pense [àa] toi|tu me manques|mon c[oœ]ur|b[ée]b[ée]|ch[ée]rie|kiss|miss you)\b|😘|😍|🥰|❤\uFE0F|💋/i },
  { intent: "humor", conf: 0.6, re: /\b(mdr|ptdr|lol|haha+|hihi|xd)\b|😂|🤣/i },
];

// \b de JavaScript ignore les lettres accentuées (« refusé » ne finit pas sur une frontière) :
// on remplace chaque \b par une frontière de mot Unicode.
const COMPILED = RULES.map((r) => ({ ...r, re: new RegExp(r.re.source.replaceAll(String.raw`\b`, UB), "iu") }));

const NEGATED_MEDIA = new RegExp(String.raw`(?:^|\s)(?:(?:pas|sans|jamais|aucune?)\s+(?:besoin\s+|envie\s+)?|plus\s+(?:besoin|envie)\s+)(?:de\s+|d'|d’)?(?:tes\s+|ta\s+|ton\s+|une\s+|des\s+|la\s+|les\s+|autre\s+)?(?:photos?|selfies?|images?|pics?|vid[ée]os?)(?=$|[,.!?\s])`, "iu");

// « pourquoi tu m'envoies pas de photo ? » reste une demande (reproche), pas un refus.
const REPROACH = new RegExp(String.raw`\bpourquoi\b|tu (?:ne )?(?:m'|me )?(?:envoies|montres|envoie) (?:jamais|pas|plus)\b`, "iu");

export function classifyIntent(text: string, opts: { isFirstMessage?: boolean } = {}): IntentResult {
  const t = String(text || "").slice(0, 2000);
  const signals: string[] = [];
  for (const r of COMPILED) {
    const m = t.match(r.re);
    // Négation : « pas de photo », « sans photo », « plus besoin de selfie » n'est jamais une demande de média.
    if (m && (r.intent === "photo_request" || r.intent === "video_request") && NEGATED_MEDIA.test(t) && !REPROACH.test(t)) continue;
    if (m) {
      signals.push(`${r.intent}:${m[0].toLowerCase().slice(0, 40)}`);
      return { intent: r.intent, confidence: r.conf, signals };
    }
  }
  if (opts.isFirstMessage) return { intent: "first_contact", confidence: 0.7, signals: ["first_message"] };
  return { intent: "small_talk", confidence: 0.5, signals };
}

export const COMMERCIAL_INTENTS: Intent[] = ["price_question", "purchase_intent", "exclusive_question"];

// ---------- Décision d'offre ----------
export type OfferLink = { id: number; title: string; url: string; price_label: string | null; active: boolean };
export type OfferContext = {
  intent: IntentResult;
  mode: string;                 // auto | validation | observation | off
  enabled: boolean;             // bot_settings.offer_on_request
  declined: boolean;            // refus explicite enregistré
  underageSignal: boolean;      // indice de minorité dans l'historique
  lastOfferAt: string | null;   // dernière offre présentée (ISO)
  links: OfferLink[];           // offres actives
  now?: number;
};
export type OfferDecision = { present: boolean; reason: string; links: OfferLink[] };

export function isAllowedOfferUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "dropp.fans" || u.hostname.endsWith(".dropp.fans"));
  } catch { return false; }
}

export function priceCents(label: string | null): number | null {
  const m = String(label ?? "").replace(/\s/g, "").match(/^(\d{1,4})(?:[.,](\d{1,2}))?(?:€|eur)$/i);
  if (!m) return null;
  return Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0);
}

export function decideOffer(c: OfferContext): OfferDecision {
  const no = (reason: string): OfferDecision => ({ present: false, reason, links: [] });
  if (!c.enabled) return no("désactivé");
  if (c.mode !== "auto" && c.mode !== "validation") return no("mode " + c.mode);
  if (!COMMERCIAL_INTENTS.includes(c.intent.intent)) return no("pas de demande commerciale");
  if (c.intent.confidence < 0.75) return no("confiance insuffisante");
  if (c.underageSignal) return no("indice de minorité");
  // Après un refus : seulement si la personne le redemande explicitement.
  if (c.declined && c.intent.intent !== "purchase_intent") return no("refus précédent");
  const links = c.links
    .filter((l) => l.active && isAllowedOfferUrl(l.url) && priceCents(l.price_label) !== null)
    .sort((x, y) => (priceCents(x.price_label)! - priceCents(y.price_label)!))
    .slice(0, 3);
  if (!links.length) return no("aucune offre valide (lien Dropp + prix)");
  if (c.lastOfferAt && c.intent.intent !== "purchase_intent") {
    const age = (c.now ?? Date.now()) - new Date(c.lastOfferAt).getTime();
    if (age < 24 * 3600_000) return no("offre déjà présentée < 24 h");
  }
  return { present: true, reason: c.intent.intent, links };
}

export function offerMessage(links: { title: string; price_label: string | null; href: string }[], intent: Intent, transparency: string | null, proactive = false): string {
  // Offre proposée d'elle-même (réglage du propriétaire) : pas de « Oui » qui répondrait à une question jamais posée.
  const head = proactive
    ? (links.length > 1 ? "Au fait, si ça te tente, j'ai quelques contenus privés :" : "Au fait, si ça te tente, j'ai un contenu privé :")
    : intent === "purchase_intent"
    ? "Avec plaisir, voilà :"
    : links.length > 1 ? "Oui, j'ai quelques contenus privés :" : "Oui, j'ai un contenu privé :";
  const lines = links.map((l) => `• ${l.title.trim()} — ${l.price_label}\n${l.href}`);
  const tail = "Le paiement et la vérification d'âge se font sur Dropp.fans. Aucune obligation, si tu as une question dis-moi.";
  return [head, ...lines, tail, transparency?.trim() || ""].filter(Boolean).join("\n\n").slice(0, 3500);
}

// ---------- Contrôle qualité ----------
const ROBOTIC = [
  /trop heureuse de te voir si enthousiaste/i,
  /tu es un homme qui sait ce qu['’]il veut/i,
  /tu as (?:vraiment )?(?:bon|du) go[uû]t/i,
  /je suis (?:ravie|heureuse) que (?:[çc]a|cela) te pla(?:ise|ît)/i,
  /n['’]h[ée]site pas [àa]/i,
  /en tant qu['’](?:ia|assistante?)/i,
  // Tics relevés dans les vraies conversations (brief V4 chatting)
  /(?:mdr\s+)?t['’]?es (?:trop )?direct(?:e)? toi/i,
  /(?:mdr\s+)?tu es (?:trop )?curieux toi/i,
  /a+h+\s+tu es (?:trop )?impatient/i,
  /tu me fais rougir/i,
  /je suis toute ou[iï]e/i,
];
const EMOJI = /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu;

export function normalizeForCompare(s: string): string {
  return s.toLowerCase().replace(EMOJI, "").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}
/** Au-delà de ce nombre de mots, une réponse n'est plus une simple formule (« oui », « merci », « bonne nuit toi »). */
export const SHORT_REPLY_WORDS = 3;
function wordCount(s: string): number {
  return normalizeForCompare(s).split(" ").filter(Boolean).length;
}
export function isShortReply(s: string): boolean {
  return wordCount(s) <= SHORT_REPLY_WORDS;
}
function bigrams(s: string): Set<string> {
  const w = normalizeForCompare(s).split(" ").filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i < w.length - 1; i++) out.add(w[i] + " " + w[i + 1]);
  if (w.length === 1) out.add(w[0]);
  return out;
}
export function similarity(a: string, b: string): number {
  const A = bigrams(a), B = bigrams(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const x of A) if (B.has(x)) inter++;
  return inter / (A.size + B.size - inter);
}
function sentences(t: string): string[] {
  return t.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

export type QualityResult = { text: string | null; issues: string[] };

// Corrige sans réécrire le fond : retire les tournures robotiques, limite les emojis,
// évite la question systématique et les réponses trop longues, bloque les répétitions.
export function qualityFix(input: string, recentAi: string[], opts: { maxEmojis?: number; maxChars?: number } = {}): QualityResult {
  const maxEmojis = opts.maxEmojis ?? 1;
  const maxChars = opts.maxChars ?? 320;
  const issues: string[] = [];
  let parts = sentences(String(input || "").trim());

  // Retire la tournure robotique (et les emojis/ponctuation qui la suivent), pas toute la phrase.
  const cleaned = parts.map((s) => ROBOTIC.reduce((acc, r) => acc.replace(new RegExp(r.source + String.raw`[\s\p{Extended_Pictographic}\uFE0F!.,…]*`, "giu"), ""), s).trim());
  if (cleaned.some((s, i) => s !== parts[i])) issues.push("robotic_phrase");
  parts = cleaned.filter(Boolean);

  // Phrase déjà dite mot pour mot récemment → retirée.
  // Les formules courtes (« oui », « merci beaucoup », « bonne nuit ») ne sont jamais retirées : les redire est naturel.
  // Une phrase de 4 à 6 mots n'est retirée que si elle figure dans les 3 dernières réponses ; au-delà, fenêtre large.
  const sentenceKeys = (msgs: string[]) => msgs.flatMap(sentences).map(normalizeForCompare).filter((s) => s.length > 12 && !isShortReply(s));
  const recentSents = new Set([
    ...sentenceKeys(recentAi).filter((s) => wordCount(s) > 6),
    ...sentenceKeys(recentAi.slice(0, 3)),
  ]);
  const b2 = parts.length;
  parts = parts.filter((s) => !recentSents.has(normalizeForCompare(s)));
  if (parts.length < b2) issues.push("repeated_sentence");

  let text = parts.join(" ").replace(/\s+([,.…])/g, "$1").trim();

  // Questions systématiques : si les 3 dernières réponses finissaient par « ? », on retire la question finale.
  const lastThreeAsked = recentAi.slice(0, 3).length === 3 && recentAi.slice(0, 3).every((m) => /\?\s*\p{Extended_Pictographic}*\s*$/u.test(m.trim()));
  if (lastThreeAsked && /\?\s*\p{Extended_Pictographic}*\s*$/u.test(text)) {
    const s = sentences(text);
    if (s.length > 1) { s.pop(); text = s.join(" "); issues.push("question_streak"); }
  }

  // Longueur : coupe à la dernière phrase complète.
  if (text.length > maxChars) {
    const s = sentences(text); let out = "";
    for (const x of s) { if ((out + " " + x).trim().length > maxChars) break; out = (out + " " + x).trim(); }
    if (out) { text = out; issues.push("too_long"); }
  }

  // Emojis : on garde les N premiers.
  let n = 0;
  const capped = text.replace(EMOJI, (e) => (++n <= maxEmojis ? e : ""));
  if (n > maxEmojis) { text = capped.replace(/\s{2,}/g, " ").replace(/\s+([,.…])/g, "$1").trim(); issues.push("emoji_excess"); }

  if (!text || text.length < 2) return { text: null, issues: [...issues, "empty_after_fix"] };
  // Réponse quasi identique à une réponse récente → ne pas envoyer.
  // Réponse courte : comparée seulement aux 3 dernières réponses, et une formule de 3 mots ou moins n'est jamais bloquée.
  // Fenêtre large (tout l'historique chargé) pour les réponses plus longues.
  const words = wordCount(text);
  const window = words <= SHORT_REPLY_WORDS ? [] : words <= 6 ? recentAi.slice(0, 3) : recentAi;
  if (window.some((r) => similarity(r, text) >= 0.8)) return { text: null, issues: [...issues, "near_duplicate"] };
  return { text, issues };
}

// ---------- Erreurs des fournisseurs IA ----------
export type AiFailure = "no_credit" | "rate_limited" | "timeout" | "content_refused" | "auth" | "provider_error";
export function classifyAiError(message: string): AiFailure {
  const m = String(message || "");
  if (/\b402\b|no credit|credits remaining|insufficient[_ ]quota|billing/i.test(m)) return "no_credit";
  if (/\b403\b.*(minors|content)|content refus/i.test(m)) return "content_refused";
  if (/\b429\b|too many|concurrent/i.test(m)) return "rate_limited";
  if (/d[ée]lai|timeout|expir/i.test(m)) return "timeout";
  if (/\b401\b|invalid api key|cl[ée].*(absente|non configur)/i.test(m)) return "auth";
  return "provider_error";
}
// Pannes qui touchent toutes les conversations : le propriétaire doit être alerté.
export const OUTAGE_FAILURES: AiFailure[] = ["no_credit", "auth"];
