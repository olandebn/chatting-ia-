// Relais IA V4 — compréhension des messages entrants (pur, sans réseau).
// - Normalise le français approximatif / SMS (« tu peu menvoyé une foto stp » → « tu peux m'envoyer une photo s'il te plaît »).
// - Regroupe les messages successifs et s'appuie sur le contexte récent (« oui vas-y » après une proposition de photo).
// - Détecte en priorité les situations sensibles (menace, vengeance, violence, harcèlement, détresse, automutilation, minorité).
// - Ne déduit JAMAIS un pouvoir d'achat d'une nationalité, d'un pays ou d'une origine : ces informations ne sont pas lues.
import { UB } from "./wordboundary.ts";
import { classifyIntent, type IntentResult } from "./v4.ts";

const re = (r: RegExp) => new RegExp(r.source.replaceAll(String.raw`\b`, UB), "iu");

// Remplacements mot à mot (après mise en minuscules). L'ordre compte : expressions d'abord.
const PHRASES: [RegExp, string][] = [
  // Orthographe phonétique fréquente (« esque », « set quoi », « ranvoi », « jai rien », « jatan »).
  [/\best[- ]?ce que\b|\besque\b|\beske\b|\besq\b|\bestce que\b|\bes que\b/g, "est-ce que"],
  [/\b(?:sets?|sé|cé|cest|c'est)\b(?= (?:quoi|koi|ça|sa|la|là|ma|celle|pas|qui|bon|vrai|moi|toi))/g, "c'est"],
  [/\bc'est sa\b/g, "c'est ça"], [/\bsa (?=va|marche|me |te |fait|d[ée]range|arrive)/g, "ça "],
  [/\br[ae]nvoi[esz]?\b|\br[ae]nvoy[eé]r?\b|\brenvoy\b/g, "renvoie"],
  [/\bl['’ ]?[ae]nvoi[esz]?\b/g, "l'envoies"],
  [/\bj['’ ]ai\b|\bjai\b/g, "j'ai"],
  [/\bre[çcs]ue?s?\b|\bresu\b/g, "reçu"],
  [/\bj['’ ]?at+[ae]n[dt]?s?\b|\bjatan\b/g, "j'attends"],
  [/\bdevan\b/g, "devant"], [/\bpigama\b|\bpyjam\b/g, "pyjama"], [/\bmiroire\b/g, "miroir"],
  [/\bpour?r?ai[st]?\b/g, "pourrais"],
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

// Compilées une seule fois au chargement du module (auparavant : recompilées à chaque appel).
const PHRASES_U: [RegExp, string][] = PHRASES.map(([r, rep]) => [new RegExp(r.source.replaceAll(String.raw`\b`, UB), "giu"), rep]);

export function normalizeFr(input: string): string {
  let t = ` ${String(input || "").toLowerCase().normalize("NFC")} `;
  t = t.replace(/[’`]/g, "'").replace(/(.)\1{3,}/g, "$1$1"); // « ouiiiii » → « ouii »
  for (const [r, rep] of PHRASES_U) t = t.replace(r, rep);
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
  call: boolean;           // demande d'appel (audio ou vidéo), ou appel manqué signalé
  directQuestion: boolean;
  acceptsProposal: boolean; // « oui / vas-y » en réponse à une proposition récente
  ambiguous: boolean;
  clarification: string | null;
  safety: Safety;
  notReceived: boolean;     // « j'ai rien », « je l'ai pas », ou « oui » à « tu l'as pas reçue ? »
  receivedConfirmed: boolean; // « oui » à « tu l'as reçue ? »
  resend: boolean;          // « renvoie », « ranvoi »
  photoSpec: PhotoSpec[];   // ce que la photo doit montrer : face, dos, selfie, miroir, tenue…
  followUp: boolean;        // relance courte (« alors ? », « je pourrais voir », « j'attends », « oui stp »)
  lang: Lang;               // langue du lot (fr par défaut)
};

// ---------- Précisions sur la photo demandée ----------
export type PhotoSpec = "front" | "back" | "selfie" | "mirror" | "face" | "outfit" | "lingerie" | "feet";
export const SPEC_RE: Record<PhotoSpec, RegExp> = {
  front: re(/\b(de (?:face|devant)|en face|vue de face)\b/),
  back: re(/\b(de dos|de derri[eè]re|ton dos|tes fesses|ton cul)\b/),
  selfie: re(/\b(selfie|autoportrait)\b/),
  mirror: re(/\b(miroir|glace)\b/),
  face: re(/\b(ton visage|ta t[eê]te|ta bouche|tes yeux|ton sourire)\b/),
  outfit: re(/\b(tenue|habill[ée]e?|robe|jupe|pyjama|ta tenue|ce que tu portes)\b/),
  lingerie: re(/\b(lingerie|sous[- ]v[eê]tements?|culotte|string|soutien[- ]gorge|nuisette|maillot)\b/),
  feet: re(/\b(tes pieds|pieds)\b/),
};
export function photoSpecs(text: string): PhotoSpec[] {
  const t = normalizeFr(text);
  return (Object.keys(SPEC_RE) as PhotoSpec[]).filter((k) => SPEC_RE[k].test(t));
}

// ---------- « Je n'ai rien reçu » ----------
const NOT_RECEIVED = re(/(?:^(?:toujours|encore) (?:rien|pas)\b)|\bje (?:ne )?vois (?:aucune?|pas (?:d'|de |la |ta |ton |les |tes )?)\s*(?:photos?|aper[çc]us?|images?)\b|\by a (?:pas|aucune?) (?:de )?(?:photos?|aper[çc]us?)\b|\b(j'ai (?:toujours )?(?:rien|pas|jamais) (?:re[çc]u|eu|vu)|j'ai rien|j'ai toujours rien|je l'ai (?:toujours )?(?:pas|jamais)|je les ai (?:toujours )?pas|rien re[çc]u|pas re[çc]u|rien (?:ne )?(?:s'affiche|arrive|est arriv[ée])|je (?:la |les |l')?vois (?:rien|pas)|[çc]a (?:n'?)?arrive pas|elle (?:n'?)?(?:est|arrive) pas|j'ai que (?:[çc]a|c'est (?:[çc]a|la|là|celle))|j'ai que (?:celle|cell)|tu (?:es|est) s[uû]re? (?:que tu|de) (?:me )?l'envoie|o[uù] (?:est|elle est) la photo|elle est o[uù] la photo|je l'ai pas re[çc]u|j'ai re[çc]u aucune?|je n'ai (?:pas|rien) (?:eu|re[çc]u) d'(?:image|photo|aper[çc]u)|^pas d'(?:image|photo|aper[çc]u)s?\b|j'ai pas eu (?:ton|ta|la|le|d'|de)|tu (?:ne )?m'as (?:pas|rien|jamais) envoy[ée]e?|je (?:ne )?re[çc]ois (?:pas|rien)|aucune? (?:photo|image|aper[çc]u)s? (?:venue?s?|arriv[ée]e?s?|re[çc]ue?s?)|y'?a (?:aucune|pas de) (?:photo|image)|je (?:ne )?vois (?:pas|aucun) d'aper[çc]us?)\b/);
// Question récente de l'IA sur la réception : négative (« tu l'as pas reçue ? ») ou positive (« tu l'as reçue ? »).
const ASK_NEG_RECEIPT = re(/\b(tu (?:l'as|les as|l'a) (?:pas|toujours pas|jamais) (?:re[çc]u|eu|vu)|(?:t'as|tu as) (?:rien|pas) re[çc]u|elle (?:est|est toujours) pas arriv[ée]e?)[^?]*\?/);
const ASK_POS_RECEIPT = re(/\b(tu (?:l'as|les as) (?:bien )?(?:re[çc]u|eu|vu)|elle est (?:bien )?arriv[ée]e?)[^?]*\?/);
const ANSWER_YES = re(/^(?:oui+|ouais|ouep|yes|si|ok|c'est [çc]a|oui c'est [çc]a|exact|exactement|voil[àa])\b/);
const ANSWER_NO = re(/^(?:non+|nan|nn|no|pas du tout|toujours pas|rien)\b/);
const FOLLOW_UP = re(/^(?:ok |oui |bon )?(?:alors|et alors|donc|bah alors|j'attends(?: toujours| encore)?|je l'attends(?: toujours| encore)?|je les attends(?: toujours| encore)?|toujours rien|je pourrais (?:voir|l'avoir|la voir)|je peux (?:voir|l'avoir|la voir)|oui s'il te pla[iî]t|stp|s'il te pla[iî]t|vas[- ]y|envoie|renvoie(?: la| moi| la moi)?|je veux voir|montre)\b[\s?!.]*$/);

const MEDIA_PHOTO = re(/\b(photos?|selfies?|images?|pics?|pictures?|aper[çc]us?|fotos?|montre[- ]?moi|te voir|la voir|les voir|ta t[eê]te|ton visage|[àa] quoi tu ressembles|de (?:face|devant|dos)|miroir|ta tenue)\b/);
const OWN_MEDIA = re(/\b(tu veux voir|je (?:veux|vais) (?:te |le |la |les )?(?:montrer|envoyer)|de moi qui|je t'ai (?:demand[ée]|envoy[ée])|ma (?:queue|bite)|mon (?:sexe|outil))\b/);
const RECEIVED_ACK = re(/\b(bien re[çc]ue?|c'est re[çc]ue?|je l'ai (?:bien )?re[çc]ue?|merci pour (?:la|ta) photo)\b/);
const MEDIA_VIDEO = re(/\b(vid[ée]o|video|appel vid[ée]o|facetime)\b/);
const ASK_VERB = re(/\b(j'attends|tu a|envoie|renvoie|m'envoyer|m'envoies|envoyer|montre|send|can i (?:have|see|get)|could i|regalame|mandami|puis[- ]je|peux[- ]je|peut[- ]tu|pourriez|auriez|je veux|je voudrais|tu peux|tu pourrais|tu as|donne|file|fais voir|t'as|j'aimerais|tu m'en|est-ce que je (?:peux|pourrais)|je (?:peux|pourrais) (?:avoir|voir|la voir|l'avoir)|(?:avoir|voir) (?:une|ta|la|ton|tes|un))\b/);
// Possessif ou article seul suivi de « photo(s) » : « tes photos », « votre photo », « and your photo? », « an photo ».
const BARE_REQUEST = re(/^(?:et |and |ok |donc |pardon |mais |bah |alors )?(?:tes|ta|ton|votre|vos|your|une|des|an?|ki|mn|mes) (?:photos?|selfies?|pics?|pictures?|fotos?)(?: (?:stp|s'il te pla[iî]t|please|bb|b[ée]b[ée]))?\s*[?!.]*$|^(?:photo|selfie) ou (?:photo|selfie)\s*[?!.]*$/);
// Commentaire sur une photo déjà vue (« jolie photo », « sur la photo », « photo de profil ») : pas une nouvelle demande,
// sauf verbe d'envoi explicite ou « une autre / d'autres ».
const PHOTO_COMMENT = re(/\b(sur (?:la|ta|cette|ma) photo|photo (?:de|du) profil|jolie photo|belle photo l[àa]|merci pour (?:la|ta) photo|j'adore (?:vraiment )?(?:tes|cette|ta)|regarder tes photos|revoir tes photos|est-ce (?:votre|ta) photo|comment tu la trouves|tu (?:la )?trouves? (?:la photo )?comment|quel(?:le)? genre de photo|tu fais quoi comme photo|[àa] quoi [çc]a sert)\b/);
const MORE = re(/\b(une autre|encore une|d'autres|encore|plus de photo|une deuxi[eè]me|une 2e|une nouvelle|re ?une)\b/);
const SAME = re(/\b(renvoie(?:[- ]la)?(?: moi)? la m[eê]me|la m[eê]me photo|la photo de tout [àa] l'heure|renvoie[- ]la)\b/);
const WHATSAPP = re(/\b(whatsapp|snap|snapchat|messenger|signal|ton num[ée]ro|ton numero|ton 06|ton 07|ton tel|ton t[ée]l[ée]phone|ton mail|ton e-?mail|ajoute[- ]moi)\b/);
const CALL = re(/\b(s'app?ell?er (?:par|ici|sur|ce soir|demain|maintenant)|on peut s'app?ell?er|(?:mon|ton|l'|le) appel\b|appel direct|r[ée]pond(?:s)? pas (?:[àa] )?mon appel|tu (?:as|a) vu (?:le |l')?appel|appelle[- ]moi|tu (?:peux|pourrais|veux) m'appeler|m'appelleras|(?:je )?(?:peux|vais|veux) t'appeler|je t'ai appel[ée]e?|t'appeler|appel(?:er)? (?:par|sur) t[ée]l[ée]gramm?e?|appel vid[ée]o|appel audio|coup de fil|facetime|on s'appelle|appelle bb|appelle b[ée]b[ée])\b/);
const MEETING = re(/\b(se voir|on se voit|se rencontrer|on se rencontre|rencontrer|te rencontrer|venir chez (?:toi|moi)|viens chez moi|je viens chez toi|rendez[- ]vous|rdv|boire un verre|un caf[ée] ensemble|irl|o[uù] tu habites|tu habites o[uù]|ton adresse|en personne)\b/);
const YES = re(/^(?:oui+|ouais|ouep|yes|yep|ok|okay|d'accord|vas[- ]y|go|envoie|carr[ée]ment|grave|bien s[uû]r|avec plaisir|je veux bien|volontiers)\b/);
const VAGUE_ONLY = re(/^(?:envoie|m'envoyer|tu m'envoies|montre|tu peux|t'envoie|alors|et alors|donc|bah|ben|hein|quoi|ok et|et)\s*\??\s*$/);

// « tu peux m'appeler Jean » : un prénom ou un surnom, pas un appel.
const CALL_NAME = /m['’]appel(?:er|le)\s+(?!maintenant|ce soir|demain|quand|sur|par|bb|b[ée]b[ée]|mon|ma|ch[ée]ri|stp|s'il|\?)\p{L}/iu;

// Langue du lot (heuristique) : sert seulement à demander au modèle de répondre dans la langue de la personne.
export type Lang = "fr" | "en" | "it" | "es";
const LANG_WORDS: Record<Exclude<Lang, "fr">, RegExp> = {
  en: /\b(you|your|the|and|i'?m|i am|is|are|have|what|how|can|my|me|love|like|do|please|honey|baby|photo of)\b/giu,
  it: /\b(sono|ciao|non|che|come|stai|mi|ti|anche|per|perch[ée]|bella|grazie|molto|foto|mandami|scusa|dormire)\b/giu,
  es: /\b(hola|que|como|estas|eres|mi amor|preciosa|regalame|foto|gracias|muy|quiero|tengo)\b/giu,
};
const FR_WORDS = /\b(je|tu|t'es|c'est|le|la|les|des|une?|est|pas|moi|toi|et|oui|non|mais|avec|pour|bien|ça|ca|j'ai|photo|merci|bisous|bb)\b/giu;
export function detectLang(raw: string): Lang {
  const t = String(raw || "").toLowerCase().replace(/[’`]/g, "'");
  const fr = (t.match(FR_WORDS) ?? []).length;
  let best: Lang = "fr", n = 0;
  for (const [k, r] of Object.entries(LANG_WORDS) as [Exclude<Lang, "fr">, RegExp][]) { const c = (t.match(r) ?? []).length; if (c > n) { n = c; best = k; } }
  // « non » / « foto » existent aussi en français : il faut une nette majorité de mots étrangers.
  return n >= 2 && n > fr ? best : "fr";
}

export function analyzeBatch(batch: Msg[], recent: Msg[] = []): Analysis {
  const raw = batch.filter((m) => m.role === "contact").map((m) => String(m.text || "").trim())
    .filter((t) => t && !/^\[(?:photo|vid[ée]o|message vocal|sticker[^\]]*|fichier|audio|position|message|vid[ée]o ronde)\]$/i.test(t)).join("\n");
  const text = normalizeFr(raw);
  const isFirst = !recent.some((m) => m.role !== "contact");
  const intent = classifyIntent(text, { isFirstMessage: isFirst });
  const safety = detectSafety(raw);
  const lastOut = [...recent].reverse().find((m) => m.role !== "contact");
  const lastOutText = normalizeFr(lastOut?.text ?? "");
  // Proposition ou annonce de photo dans le dernier message sortant (avec ou sans point d'interrogation).
  // La légende d'une vraie photo (« [Photo envoyée] … ») n'est pas une proposition : le « oui » suivant n'en redemande pas une.
  const lastOutRaw = String(lastOut?.text ?? "").trim();
  const lastIsRealMedia = /^\[(?:Photo envoyée|Vidéo envoyée|Aperçu envoyé|Média payant)/u.test(lastOutRaw) || (lastOut?.role === "owner" && /^\[(?:photo|vid[ée]o)\]$/iu.test(lastOutRaw));
  const proposalPhoto = !lastIsRealMedia && /\b(photo|aper[çc]u|selfie)\b.*\?|\btu veux (?:que je|une|voir)|\bje (?:t'|te )?(?:en )?(?:envoie|montre|r?envoie) (?:un|une|le|la|mon|ma)?\s*(?:petit |petite )?(?:aper[çc]u|photo|selfie)/iu.test(lastOutText);

  let media: Analysis["media"] = null;
  if (MEDIA_VIDEO.test(text) && !/appel vid[ée]o|facetime/iu.test(text)) media = "video";
  else if (MEDIA_PHOTO.test(text) && (ASK_VERB.test(text) || /\?/.test(text) || MORE.test(text) || /^(?:une )?photo\b/iu.test(text))) media = "photo";
  else if (BARE_REQUEST.test(text.trim())) media = "photo";
  if (media === "photo" && PHOTO_COMMENT.test(text) && !/\b(?:envoie|m'envoyer|m'envoies|une autre|d'autres|encore une|nouvelle)\b/iu.test(text)) media = null;
  // Le contact propose SON média ou parle d'une demande passée : ce n'est pas une demande de photo.
  //   « Tu veux voir une vidéo de moi… », « je veux le montrer un selfie », « parce que je t'ai demandé une photo ».
  if (media && OWN_MEDIA.test(text) && !/\b(?:envoie|m'envoyer|envoie[- ]moi|montre[- ]moi)\b/iu.test(text)) media = null;
  // « OK c'est bien reçu merci » : accusé de réception, jamais une nouvelle demande.
  const ackReceived = RECEIVED_ACK.test(text);
  if (ackReceived && !/\b(?:une autre|encore|nouvelle)\b/iu.test(text)) media = null;
  const acceptsProposal = !ackReceived && YES.test(text.trim()) && proposalPhoto;
  if (!media && acceptsProposal) media = "photo";

  const vague = VAGUE_ONLY.test(text.trim());
  // Ambiguïté : verbe sans objet, sans contexte récent pour lever le doute.
  const ambiguous = !media && vague && !proposalPhoto;
  const clarification = ambiguous ? pickClarification(text, recent) : null;

  // Réponses courtes interprétées avec la question précédente. « non » n'est JAMAIS une acceptation.
  const askedNeg = ASK_NEG_RECEIPT.test(lastOutText), askedPos = !askedNeg && ASK_POS_RECEIPT.test(lastOutText);
  const shortAnswer = text.trim().length <= 40;
  const notReceived = NOT_RECEIVED.test(text)
    || (shortAnswer && askedNeg && (ANSWER_YES.test(text.trim()) || ANSWER_NO.test(text.trim())) && !/^si\b/iu.test(text.trim()))
    || (shortAnswer && askedPos && ANSWER_NO.test(text.trim()));
  const receivedConfirmed = !notReceived && (ackReceived || shortAnswer && ((askedPos && ANSWER_YES.test(text.trim())) || (askedNeg && /^si\b/iu.test(text.trim()))));
  const resend = re(/\brenvoie\b/).test(text);
  const followUp = FOLLOW_UP.test(text.trim());
  if (!media && resend) media = "photo";

  return {
    text, raw, intent, media, notReceived, receivedConfirmed, resend, followUp, photoSpec: photoSpecs(raw),
    sameAgain: SAME.test(text),
    moreMedia: MORE.test(text),
    whatsapp: WHATSAPP.test(text),
    meeting: MEETING.test(text),
    call: CALL.test(text) && !CALL_NAME.test(raw),
    lang: detectLang(raw),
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

// ---------- Question directe sur l'identité (IA, robot, personne réelle) ----------
// Réponse toujours transparente : le personnage est une créatrice virtuelle aidée par une IA (jamais « une vraie personne »).
const IDENTITY_Q = new RegExp(String.raw`(?:\b(?:tu|vous)\s+(?:es|êtes|serais|serait)\s+(?:une?\s+|vraiment\s+une?\s+)?(?:ia|intelligence artificielle|bot|robot|virtuelle?|programme|chatbot)\b|\b(?:are you|is this|r u)\s+(?:an?\s+|really\s+an?\s+)?(?:ai|bot|robot|real)\b|\bc['’]est\s+(?:une?\s+)?(?:ia|bot|robot|chatgpt)\s+qui\b|\b(?:tu|vous)\s+(?:es|êtes)\s+(?:une\s+)?(?:vraie?|r[eé]elle?)(?:\s+(?:personne|femme|fille))?\s*\?|\best[- ]ce\s+que\s+(?:tu|vous)\s+(?:es|êtes)\s+(?:une\s+)?(?:vraie?|r[eé]elle?|humaine?|une\s+ia)|\b(?:tu|vous)\s+(?:es|êtes)\s+humaine?\b|\bqui\s+(?:m['’]|me\s+)?(?:[ée]cri[st]|r[ée]pond)\s+(?:vraiment|en vrai)?)`, "iu");
export function isIdentityQuestion(raw: string): boolean {
  // « t'es une IA ? », « t es un bot » : même question que « tu es… ».
  return IDENTITY_Q.test(String(raw || "").replace(/[’`]/g, "'").replace(/(^|[^\p{L}])t(?:'| )es(?=\s)/giu, "$1tu es"));
}
