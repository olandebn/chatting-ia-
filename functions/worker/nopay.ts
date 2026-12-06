// Relais IA V6 — qualification « Pas payé » : refus commercial explicite → suspension de l'IA.
// Module pur, sans dépendance : copié tel quel dans le worker, le webhook et l'API.
//
// Principe : on ne suspend que sur un refus clair d'acheter ou de payer. Tout signal d'intérêt, de report,
// de question de prix ou de difficulté de paiement l'emporte : en cas de doute, on ne suspend pas.
// Ne pas avoir encore acheté n'est jamais un refus.

export type NoPaySignal = "refusal" | "postpone" | "price_question" | "payment_difficulty" | "payment_info" | "interest" | "weak_refusal" | "none";
export type NoPayDecision = { suspend: boolean; signal: NoPaySignal; kind: string | null; reason: string; matched: string | null };

/** Minuscules, sans accents, apostrophes et espaces uniformisés, quelques formes SMS courantes. */
export function normalizeNoPay(text: string): string {
  let t = String(text ?? "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  t = t.replace(/[’`´]/g, "'").replace(/[^\p{L}\p{N}'?!.,\s]/gu, " ").replace(/\s+/g, " ").trim();
  return t
    .replace(/\bj ?veux\b/g, "je veux").replace(/\bjveu\b/g, "je veux").replace(/\bveu\b/g, "veux")
    .replace(/\bj ?vais\b/g, "je vais").replace(/\bchui[s]?\b/g, "je suis").replace(/\bjsuis\b/g, "je suis")
    .replace(/\bpa\b/g, "pas").replace(/\bpo\b/g, "pas").replace(/\bmrc\b/g, "merci").replace(/\bnn\b/g, "non")
    .replace(/\bjai\b/g, "j'ai")
    .replace(/\bj ?(paie|paye|payerai|paierai)\b/g, "je $1").replace(/\bjach(ete|eterai)\b/g, "j'ach$1")
    .replace(/\bjsp\b/g, "je sais pas");
}

const R = (s: string) => new RegExp(s, "u");

// --- Signaux qui empêchent toute suspension (intérêt, report, question, difficulté, simple information) ---
const POSTPONE = R(String.raw`\b(?:pas (?:maintenant|tout de suite|aujourd'hui|ce soir|pour l'instant|pour le moment)|plus tard|demain|tout a l'heure|la semaine prochaine|ce week ?end|fin du mois|en fin de mois|quand (?:j'aurai|je serai|je toucherai|j'aurais)|apres (?:ma|mon|le|la) (?:paye|paie|salaire|virement)|je reviens|je te redis|je te dis (?:plus tard|demain)|je verrai|on verra|je reflechis|laisse ?moi (?:reflechir|le temps)|je (?:ne )?sais pas (?:trop|encore|si)|j'hesite|peut ?etre)\b`);
const FUTURE_PAY = R(String.raw`\b(?:je (?:te )?(?:(?:paierai|payerai|vais payer|vais acheter|vais prendre|vais te payer)(?! (?:jamais|rien|pas|aucun))|achete(?:rai)? (?:demain|ce soir|bientot|plus tard))|je (?:te )?paye (?:demain|ce soir|bientot|plus tard|tout a l'heure)|je (?:le |la |les )?prends|je veux (?:bien )?(?:acheter|payer|prendre|le pack|l'offre))\b`);
const PRICE_Q = R(String.raw`\b(?:combien|quel (?:est le )?prix|quels? tarifs?|c'est quoi (?:le prix|les prix|tes prix|tes tarifs)|ca coute|ca fait combien|t'as quoi comme|tu proposes quoi|y a quoi)\b`);
const PAY_DIFFICULTY = R(String.raw`\b(?:pas de (?:carte|cb|paypal|compte bancaire|moyen de paiement)|(?:j'ai|je n'ai) (?:pas|plus) de (?:carte|cb|paypal)|carte (?:bancaire )?(?:refusee|bloquee|expiree)|paiement (?:refuse|bloque|echoue)|comment (?:on |je |tu )?(?:paie|paye|payer|fait pour payer)|ca (?:marche|passe|fonctionne) pas|j'arrive pas a (?:payer|acheter)|je n'arrive pas a (?:payer|acheter)|pas reussi a (?:payer|acheter)|probleme (?:de|pour) (?:paiement|payer)|bug)\b`);
// Manque de moyens : ce n'est pas un refus. Il ne suspend jamais à lui seul, mais n'efface pas un refus explicite
// dans le même message (« j'ai pas d'argent, je n'achète rien » reste un refus).
const NO_MONEY = R(String.raw`\b(?:pas (?:les|assez de) moyens|pas (?:d'argent|de thune|de sous|un rond)|fauchee?|a sec)\b`);
const PAY_INFO = R(String.raw`\b(?:(?:j'ai|je n'ai) (?:pas|toujours pas) encore (?:paye|achete|regle)|pas encore (?:paye|achete|regle))\b`);

// --- Refus explicites (suspension) ---
const NO_PAY: { kind: string; re: RegExp }[] = [
  { kind: "no_pay", re: R(String.raw`\bje (?:ne )?(?:veux|vais|compte|souhaite) (?:pas|rien|jamais|absolument pas) (?:te |t')?(?:payer|acheter|depenser|rien (?:payer|acheter|depenser))\b`) },
  { kind: "no_pay", re: R(String.raw`\bje (?:ne )?(?:veux|vais) (?:rien|pas) (?:te |t')?(?:acheter|payer)\b`) },
  { kind: "no_pay", re: R(String.raw`\b(?:j'|je (?:ne |n')?)(?:acheterai|payerai|paierai) (?:rien|jamais|pas|aucun)\b`) },
  { kind: "no_pay", re: R(String.raw`\b(?:je (?:ne |n')?|j')(?:achete|paie|paye) (?:rien|jamais)\b`) },
  { kind: "no_pay", re: R(String.raw`\bje (?:ne )?(?:paie|paye|payerai|paierai|achete|acheterai) pas\b`) },
  { kind: "no_pay", re: R(String.raw`\b(?:pas|aucune) (?:envie|intention|question) (?:de |d')(?:payer|depenser|acheter|sortir (?:de l'argent|un centime|un euro))\b`) },
  { kind: "free_only", re: R(String.raw`\b(?:gratuit ou rien|que (?:du |le )?gratuit|seulement (?:du |le )?gratuit|je (?:veux|prends) (?:que|seulement) (?:du |le )?gratuit)\b`) },
  { kind: "no_pay", re: R(String.raw`\b(?:hors de question|pas question) (?:que je (?:paie|paye|achete)|de payer|d'acheter)\b`) },
  { kind: "chat_only", re: R(String.raw`\bjuste (?:discuter|parler|papoter|causer|echanger)\b.{0,25}\b(?:pas|sans|rien) (?:acheter|payer|depenser)\b`) },
  { kind: "chat_only", re: R(String.raw`\b(?:pas|sans) (?:acheter|payer)\b.{0,25}\bjuste (?:discuter|parler|papoter|causer)\b`) },
  { kind: "chat_only", re: R(String.raw`\bje (?:suis|viens) (?:la |ici )?(?:juste|seulement|que|uniquement) pour (?:parler|discuter|papoter|causer|tchatter|echanger)\b`) },
  { kind: "not_interested_paid", re: R(String.raw`\b(?:pas|plus|aucunement|vraiment pas) interess(?:e|ee|es|ees) par (?:tes|vos|les|ton|ta|ce|cette|ces) (?:photos?|contenus?|offres?|medias?|videos?|packs?|trucs?|services?)(?: (?:payant|payante|payants|payantes|prives?|exclusifs?))?\b`) },
  { kind: "not_interested_paid", re: R(String.raw`\b(?:tes|vos|les) (?:photos?|contenus?|offres?|packs?|videos?) payant(?:e|s|es)?\b.{0,30}\b(?:pas interess|non merci|ca m'interesse pas|sans moi|je passe)`) },
  { kind: "too_expensive_refusal", re: R(String.raw`\b(?:trop cher|c'est cher|hors de prix)\b.{0,30}\b(?:non merci|sans moi|je passe|pas pour moi|laisse tomber|je prends pas|je vais pas (?:payer|acheter|prendre)|non)\b`) },
  { kind: "too_expensive_refusal", re: R(String.raw`\b(?:non merci|sans moi|je passe)\b.{0,30}\b(?:trop cher|c'est cher|hors de prix)\b`) },
  { kind: "no_pay", re: R(String.raw`\b(?:i (?:won't|will not|don't want to) (?:pay|buy)|i'm not (?:paying|buying)|not paying|no way i'm paying)\b`) },
];

// Refus courts qui ne suffisent seuls que juste après une offre présentée.
const SHORT_REFUSAL_AFTER_OFFER = R(String.raw`^(?:non merci|pas interesse(?:e)?|ca m'interesse pas|ca ne m'interesse pas|je suis pas interesse(?:e)?|je ne suis pas interesse(?:e)?|sans moi|je passe|pas pour moi)[\s!.]*$`);

function firstMatch(re: RegExp, t: string): string | null { const m = t.match(re); return m ? m[0] : null; }

/**
 * Décide si un lot de messages du contact constitue un refus commercial clair justifiant la suspension de l'IA.
 * offerPending : une offre (lien ou Stars) a été présentée récemment et n'est pas réglée.
 */
export function classifyNoPay(text: string, ctx: { offerPending: boolean }): NoPayDecision {
  const t = normalizeNoPay(text);
  if (!t) return { suspend: false, signal: "none", kind: null, reason: "Message vide", matched: null };

  // 1. Tout signal d'intérêt, de report ou de difficulté : jamais de suspension.
  const blockers: [NoPaySignal, RegExp, string][] = [
    ["interest", FUTURE_PAY, "Intention d'acheter ou de payer"],
    ["postpone", POSTPONE, "Report ou hésitation, pas un refus définitif"],
    ["price_question", PRICE_Q, "Question sur le prix"],
    ["payment_difficulty", PAY_DIFFICULTY, "Difficulté de paiement, pas un refus"],
    ["payment_info", PAY_INFO, "Simple information sur un paiement à venir"],
  ];
  for (const [signal, re, reason] of blockers) {
    const m = firstMatch(re, t);
    if (m) return { suspend: false, signal, kind: null, reason, matched: m };
  }

  // 2. Refus explicite et contextualisé (achat, paiement, contenu payant).
  for (const { kind, re } of NO_PAY) {
    const m = firstMatch(re, t);
    if (m) return { suspend: true, signal: "refusal", kind, reason: `Refus explicite : « ${m} »`, matched: m };
  }

  // 3. Refus court (« non merci », « pas intéressé ») : seulement s'il répond à une offre qui vient d'être présentée.
  const broke = firstMatch(NO_MONEY, t);
  if (broke) return { suspend: false, signal: "payment_difficulty", kind: null, reason: "Manque de moyens, pas un refus", matched: broke };

  const short = firstMatch(SHORT_REFUSAL_AFTER_OFFER, t);
  if (short) {
    return ctx.offerPending
      ? { suspend: true, signal: "refusal", kind: "offer_refused", reason: `Refus de l'offre présentée : « ${short} »`, matched: short }
      : { suspend: false, signal: "weak_refusal", kind: null, reason: "Refus sans offre en cours : contexte insuffisant", matched: short };
  }
  return { suspend: false, signal: "none", kind: null, reason: "Aucun refus commercial explicite", matched: null };
}

// Demande explicite de reprise après un refus (signalée au propriétaire, ne réactive jamais l'IA).
const RESUME = R(String.raw`\b(?:je (?:veux|voudrais|vais|aimerais) (?:finalement )?(?:acheter|payer|prendre|commander|le pack|l'offre|tes photos)|finalement (?:je (?:veux|prends|vais)|ok|oui|d'accord)|j'ai change d'avis|je change d'avis|c'est combien|combien (?:pour|c'est|coute)|quel (?:est le )?prix|tu peux (?:me )?(?:renvoyer|reenvoyer|envoyer|redonner) (?:l'offre|le lien|le prix)|reactive|redemarre l'ia|je suis (?:finalement )?interesse)\b`);
export function detectResumeRequest(text: string): boolean {
  const t = normalizeNoPay(text);
  return !!t && RESUME.test(t) && !NO_PAY.some(({ re }) => re.test(t));
}

/** Message d'un contact suspendu qui demande clairement d'arrêter : la demande d'arrêt reste prioritaire. */
export const SUSPENDED_MARKER = "IA suspendue pour ce contact";
