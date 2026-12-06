// Relais IA V4 — registre d'actions typées, sélection des médias gratuits, validateur d'affirmations (pur).
// Principe : le modèle de langage n'écrit que du texte. Toute action réelle (photo, lien, paiement…)
// est décidée par le backend, validée ici, exécutée par l'exécuteur, puis prouvée (message_id Telegram).
import { UB } from "./wordboundary.ts";
import { inventedOffer, preparationClaim, type Sellable } from "./offer_truth.ts";

export const ACTION_TYPES = [
  "SEND_FREE_PHOTO", "SEND_FREE_VIDEO", "SEND_PAID_MEDIA", "PRESENT_OFFER",
  "CREATE_PAYMENT_LINK", "CHECK_PAYMENT_STATUS", "SEND_TEXT", "HANDOFF_TO_HUMAN",
  "PRESENT_STARS_OFFER", "RECORD_REFUSAL",
] as const;
export type ActionType = typeof ACTION_TYPES[number];

export type MediaItem = { ref: string; kind: "photo" | "video"; tier: "free" | "paid"; caption?: string | null; link_id?: number | null; label?: string | null; id?: number | null; globalSent?: number };
export type Delivery = { media_ref: string; action: ActionType; status: "reserved" | "sent" | "failed" | "unconfirmed"; at: string };

export type Action =
  | { type: "SEND_FREE_PHOTO"; media: MediaItem; caption: string | null }
  | { type: "SEND_FREE_VIDEO"; media: MediaItem; caption: string | null }
  | { type: "SEND_PAID_MEDIA"; media: MediaItem; payment_id: string; caption: string | null }
  | { type: "PRESENT_OFFER"; intent: string }
  | { type: "CREATE_PAYMENT_LINK"; link_id: number }
  | { type: "CHECK_PAYMENT_STATUS"; link_id: number | null }
  | { type: "SEND_TEXT"; text: string }
  | { type: "HANDOFF_TO_HUMAN"; reason: string }
  | { type: "PRESENT_STARS_OFFER"; offer_id: number }
  | { type: "RECORD_REFUSAL"; scope: "offer" | "commercial" | "all"; kind: string; offer_id: number | null };

export type ValidationContext = { paymentConfirmed: boolean; confirmedPaymentIds: string[]; safetyHigh: boolean; underage: boolean };

// Validation stricte des paramètres. Retourne la raison du refus, ou null si l'action est valide.
export function validateAction(a: Action, c: ValidationContext): string | null {
  if (!ACTION_TYPES.includes(a?.type as ActionType)) return "type d'action inconnu";
  const mediaOk = (m: MediaItem | undefined, kind: "photo" | "video", tier: "free" | "paid") =>
    !!m && typeof m.ref === "string" && /^[\w./-]{3,300}$/.test(m.ref) && !m.ref.includes("..") && m.kind === kind && m.tier === tier;
  const commercial = ["SEND_PAID_MEDIA", "PRESENT_OFFER", "CREATE_PAYMENT_LINK", "PRESENT_STARS_OFFER"].includes(a.type);
  if (c.underage && !["SEND_TEXT", "HANDOFF_TO_HUMAN", "RECORD_REFUSAL"].includes(a.type)) return "indice de minorité : seules les réponses neutres sont permises";
  if (c.safetyHigh && (commercial || a.type.startsWith("SEND_FREE"))) return "situation sensible : médias et offres suspendus";
  switch (a.type) {
    case "SEND_FREE_PHOTO": return mediaOk(a.media, "photo", "free") ? capOk(a.caption) : "photo gratuite invalide";
    case "SEND_FREE_VIDEO": return mediaOk(a.media, "video", "free") ? capOk(a.caption) : "vidéo gratuite invalide";
    case "SEND_PAID_MEDIA":
      if (!c.paymentConfirmed || !c.confirmedPaymentIds.includes(a.payment_id)) return "paiement non confirmé";
      return a.media && a.media.tier === "paid" && /^[\w./-]{3,300}$/.test(a.media.ref) ? capOk(a.caption) : "média payant invalide";
    case "PRESENT_OFFER": return typeof a.intent === "string" && a.intent.length < 40 ? null : "intention invalide";
    case "CREATE_PAYMENT_LINK":
    case "CHECK_PAYMENT_STATUS": {
      const id = (a as any).link_id;
      return id === null && a.type === "CHECK_PAYMENT_STATUS" ? null : Number.isInteger(id) && id > 0 ? null : "lien invalide";
    }
    case "SEND_TEXT": return typeof a.text === "string" && a.text.trim().length > 0 && a.text.length <= 4000 ? null : "texte vide ou trop long";
    case "HANDOFF_TO_HUMAN": return typeof a.reason === "string" && a.reason.length > 0 ? null : "raison manquante";
    case "PRESENT_STARS_OFFER": return Number.isInteger(a.offer_id) && a.offer_id > 0 ? null : "offre Stars invalide";
    case "RECORD_REFUSAL": return ["offer", "commercial", "all"].includes(a.scope) ? null : "portée de refus invalide";
  }
}
const capOk = (c: string | null) => (c === null || (typeof c === "string" && c.length <= 1024) ? null : "légende trop longue");

// Identifiant d'opération unique et déterministe : la même action pour la même réponse ne peut pas
// être exécutée deux fois (contrainte unique en base), même si le worker est relancé.
export function operationId(replyId: number | string, a: Action, attempt = 0): string {
  const key = "media" in a ? (a as any).media.ref : a.type === "CREATE_PAYMENT_LINK" || a.type === "CHECK_PAYMENT_STATUS" ? String(a.link_id) : a.type === "HANDOFF_TO_HUMAN" ? a.reason : a.type === "PRESENT_STARS_OFFER" ? String(a.offer_id) : a.type === "RECORD_REFUSAL" ? a.scope : "";
  return `${replyId}:${a.type}:${key}${attempt ? `:r${attempt}` : ""}`.slice(0, 200);
}

// ---------- Sélection des médias gratuits (règle anti-répétition stricte) ----------
// • Une photo gratuite envoyée (confirmée par Telegram) à un contact est inéligible pour toujours pour ce contact.
//   Un envoi « non confirmé » (Telegram n'a pas répondu) est aussi exclu par prudence : la photo est peut-être arrivée.
//   Un échec certain ne compte pas : la photo reste éligible.
// • Une seule photo gratuite par contact et par jour calendaire (Europe/Paris), comptée sur les envois confirmés.
// • Parmi les photos jamais vues, tirage aléatoire pondéré : les moins envoyées globalement sortent plus souvent.
const PARIS = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris", year: "numeric", month: "2-digit", day: "2-digit" });
export function parisDay(at: string | number | Date): string { return PARIS.format(new Date(at)); }

const isFree = (d: Delivery) => d.action === "SEND_FREE_PHOTO" || d.action === "SEND_FREE_VIDEO";
export type FreeMediaStatus = { available: number; unseen: MediaItem[]; seenRefs: string[]; sentToday: boolean; lastSent: Delivery | null };
export function freeMediaStatus(catalog: MediaItem[], deliveries: Delivery[], kind: "photo" | "video", now: number = Date.now()): FreeMediaStatus {
  const free = catalog.filter((m) => m.tier === "free" && m.kind === kind);
  const seen = new Set(deliveries.filter((d) => isFree(d) && (d.status === "sent" || d.status === "unconfirmed")).map((d) => d.media_ref));
  const sent = deliveries.filter((d) => isFree(d) && d.status === "sent").sort((a, b) => b.at.localeCompare(a.at));
  const today = parisDay(now);
  return {
    available: free.length,
    unseen: free.filter((m) => !seen.has(m.ref)),
    seenRefs: [...seen],
    sentToday: sent.some((d) => parisDay(d.at) === today),
    lastSent: sent[0] ?? null,
  };
}
export function pickFreeMedia(unseen: MediaItem[], random: () => number = Math.random): MediaItem | null {
  if (!unseen.length) return null;
  const w = unseen.map((m) => 1 / (1 + Math.max(0, m.globalSent ?? 0)));
  let r = random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < unseen.length; i++) { r -= w[i]; if (r < 0) return unseen[i]; }
  return unseen[unseen.length - 1];
}

// ---------- Validateur d'affirmations avant envoi ----------
// Bloque toute phrase qui affirme une action non confirmée par le système.
export type ClaimKind = "whatsapp" | "other_message" | "photo_sent" | "photo_promise" | "receipt_assumed" | "preview_referenced" | "video_sent" | "link_sent" | "payment_received" | "delivered" | "notification" | "network_issue" | "contact_details" | "meeting" | "call" | "human_claim" | "voice_sent" | "offer_invented" | "prep_promise";

const r = (x: RegExp) => new RegExp(x.source.replaceAll(String.raw`\b`, UB), "iu");
const CLAIMS: { kind: ClaimKind; re: RegExp }[] = [
  { kind: "whatsapp", re: r(/\b(whats ?app|snap(?:chat)?|signal|messenger|telegram perso|mon num[ée]ro|mon 0[67]|t['’]?ajoute(?:r)? sur|je t['’]?(?:ajoute|appelle|[ée]cris) sur)\b/) },
  { kind: "other_message", re: r(/\b(je (?:viens de |t['’]?ai )(?:te )?(?:r?envoy[ée]|[ée]crit|laiss[ée]) (?:un |une |des |le |mon )?(?:petit )?(?:message|msg|texto|sms|vocal|mail)|regarde (?:tes|ton) (?:messages?|mails?|sms|bo[iî]te|t[ée]l[ée]phone|whats ?app)|je t['’]?ai r[ée]pondu (?:l[àa]-bas|ailleurs|en priv[ée]))\b/) },
  { kind: "photo_sent", re: r(/\b(je (?:viens de |t['’]?ai )(?:te |t['’])?(?:r?envoy[ée]|envoie|mis|partag[ée])(?:[^.!?\n]{0,30})\b(?:photos?|selfies?|images?|pics?|aper[çc]us?)|(?:voil[àa]|voici|tiens)[^.!?\n]{0,25}\b(?:photos?|selfies?|images?|aper[çc]us?)|regarde (?:la|ma|cette) (?:photo|image)|tu as (?:vu|re[çc]u|aim[ée]) (?:la|ma|les|mes) (?:photos?|images?)|je (?:vais )?(?:te |t['’])?(?:r?envoie|r?envoyer|montre|montrer)[^.!?\n]{0,25}\b(?:photos?|selfies?|images?|pics?|aper[çc]us?)|je (?:te |t['’])?(?:l['’]|la |les )?ai (?:bien |d[ée]j[àa] |pourtant )?(?:r?envoy[ée]e?s?|montr[ée]e?s?|partag[ée]e?s?)|que je (?:te |t['’])(?:ai |les ai |l['’]ai )?(?:r?envoy[ée]e?s?|montr[ée]e?s?))\b/) },
  { kind: "video_sent", re: r(/\b(je (?:viens de |t['’]?ai )(?:te |t['’])?(?:r?envoy[ée]|envoie|partag[ée])(?:[^.!?\n]{0,30})\bvid[ée]os?|(?:voil[àa]|voici|tiens)[^.!?\n]{0,25}\bvid[ée]os?|tu as (?:vu|re[çc]u|aim[ée]) (?:la|ma|les|mes) vid[ée]os?|je (?:vais )?(?:te |t['’])?(?:r?envoie|r?envoyer|montre|montrer)[^.!?\n]{0,25}\bvid[ée]os?)\b/) },
  { kind: "link_sent", re: r(/\b(je (?:viens de |t['’]?ai )(?:te |t['’])?(?:r?envoy[ée]|donn[ée]|mis) (?:le|un|mon) lien|clique sur le lien (?:que je t['’]?ai|au[- ]dessus))\b/) },
  { kind: "payment_received", re: r(/\b(j['’]?ai (?:bien )?re[çc]u ton (?:paiement|argent|virement)|paiement (?:bien )?(?:re[çc]u|valid[ée]|confirm[ée])|c['’]est (?:bien )?pay[ée]|merci pour ton (?:achat|paiement))\b/) },
  { kind: "delivered", re: r(/\b(c['’]est d[ée]bloqu[ée]|je (?:t['’]?ai |viens de )d[ée]bloqu[ée]|tu as (?:maintenant )?acc[eè]s|ton acc[eè]s est (?:activ[ée]|ouvert)|c['’]est livr[ée])\b/) },
  { kind: "notification", re: r(/\b(je (?:t['’]?ai|viens de te) (?:notifi[ée]|envoy[ée] une notif)|tu as d[ûu] recevoir une notif)\b/) },
  { kind: "network_issue", re: r(/\b(r[ée]seau (?:est )?(?:vraiment )?(?:capricieux|nul|pourri|lent)|(?:probl[eè]me|souci|bug) (?:de |du )?(?:r[ée]seau|connexion|t[ée]l[ée]phone|appli|telegram)|[çc]a (?:ne )?(?:veut pas |pas )?(?:passe|charge) pas|mon t[ée]l[ée]phone (?:bug|beugue|plante)|telegram (?:bug|beugue|plante)|(?:le )?syst[eè]me a d[ûu] (?:bug|beug)[a-zé]*|a d[ûu] (?:bugu|beugu)er|(?:les |parfois les )?notifications? (?:tardent|ne (?:marchent|s'affichent|arrivent) pas|bug))\b/) },
  // Appels (audio ou vidéo) : le personnage ne peut ni appeler ni être appelé, ni « voir passer » un appel, ni garder un numéro.
  { kind: "call", re: r(/\b(je (?:te |t['’])(?:appellerai|rappellerai|rappelle)|je (?:te |t['’])appelle(?! (?:mon|ma|b[ée]b[ée]|ch[ée]ri)|\s*sur)|je vais (?:te |t['’])(?:appeler|rappeler)|tu peux m['’]appeler|appelle[- ]moi|on (?:peut |pourra |va )?s['’]appeler|(?:pas|rien) vu (?:passer )?(?:l['’]|ton |d['’]|un )appel|j['’]ai (?:rat[ée]|manqu[ée]) (?:ton |l['’]|un )appel|je (?:note|garde|enregistre|prends|retiens) ton (?:num[ée]ro|t[ée]l)|appel vid[ée]o (?:ce soir|demain|bient[ôo]t|plus tard))\b/) },
  { kind: "meeting", re: r(/\b(je (?:vais|peux|veux) (?:venir|passer) te voir|viens (?:chez moi|me voir)|on (?:se voit|se retrouve|se rencontre) (?:ce soir|demain|chez moi|en vrai|bient[ôo]t)|je t['’]?attends (?:chez moi|[àa] la maison|dans mon lit)|rendez[- ]vous (?:ce soir|demain|chez))\b/) },
  // Le personnage est virtuel : jamais « je suis une vraie personne », « je ne suis pas une IA ».
  { kind: "human_claim", re: r(/\b(je suis (?:une |bien une )?(?:vraie|r[ée]elle)(?: personne| femme| fille)?|je suis (?:bien |vraiment )?humaine|je ne suis pas (?:une |un )?(?:ia|bot|robot|intelligence artificielle|programme|chatbot)|je suis pas (?:une |un )?(?:ia|bot|robot)|(?:une |un )?vraie personne derri[eè]re|c'est (?:vraiment |bien )?moi qui (?:t'|te )?(?:[ée]cris|r[ée]ponds))\b/) },
  // V6 (finalisation) : appels passés ou manqués inventés, paiement « arrivé », livraison ou envoi du pack annoncé par le modèle.
  { kind: "call", re: r(/\b(je (?:t['’]?ai|vous ai) (?:appel[ée]|t[ée]l[ée]phon[ée])|j['’]?ai (?:essay[ée]|tent[ée]) de (?:t['’]|te )?(?:appeler|joindre|t[ée]l[ée]phoner)|(?:vu|eu|re[çc]u) ton appel|appel manqu[ée]|tu as (?:rat[ée]|manqu[ée]) mon appel|mon appel|on s['’]appelle|on peut s['’]appeler|je t['’]?ai rappel[ée])\b/) },
  { kind: "payment_received", re: r(/\b((?:ton |le |ce )?(?:virement|paiement|transfert|versement|achat)(?: est| a)? (?:bien )?(?:arriv[ée]|re[çc]u|pass[ée]|valid[ée]|confirm[ée]|pris en compte)|j['’]?ai (?:bien )?(?:vu|re[çc]u) (?:ton |le )?(?:virement|paiement|argent|transfert|achat))\b/) },
  { kind: "delivered", re: r(/\b((?:je t['’]?ai|j['’]?ai) (?:bien )?(?:livr[ée]|tout envoy[ée]|envoy[ée] (?:le|ton|ta|tes) (?:pack|commande|contenu|achat))|(?:le |ton |ta )?(?:pack|commande|contenu|achat)(?: est| a [ée]t[ée])? (?:bien )?(?:livr[ée]e?|envoy[ée]e?|parti|d[ée]bloqu[ée]e?)|c['’]est (?:bien |d[ée]j[àa] )?envoy[ée]|je t['’]?(?:enverrai|envoie|livre) (?:le|ton|ta|tes|du|ce) (?:pack|contenu|commande|achat))\b/) },
];
const CONTACT_DETAILS =/(?:\+?\d[\d .-]{7,}\d)|[\w.+-]+@[\w-]+\.[\w.]+/;
// Dans une conversation où il est question de photo : « voilà », « tiens », « regarde plus haut »… désignent une photo.
const PHOTO_DEICTIC = r(/(?:^(?:re)?voil[àa]\b|^voici\b|^tiens\b|\bla (?:re)?voil[àa]\b|\bla voici\b|c'est celle[- ]l[àa]|\bregarde (?:plus haut|au[- ]dessus|bien|ton historique|dans (?:le|ta|la) (?:chat|conv|discussion))|\bscroll|\bremonte (?:la|dans la|un peu)|\bv[ée]rifi[ée]? (?:bien )?ton historique|\bhistorique de messages|\btu (?:la |les |l')?vois (?:bien )?maintenant|\btu peux (?:v[ée]rifier|regarder)|^(?:alors |bon |ok |bah )?regarde\b|📸|\ble lien ne (?:doit|marche|fonctionne)|\bessaie de (?:cliquer|regarder|recharger)|\bc'est (?:en route|parti)\b|\b(?:elle|il|[çc]a) (?:est )?(?:en route|part)\b|\boubli[ée] de (?:te )?(?:la |les |l')?(?:joindre|mettre|envoyer)|\bregarde (?:celle|celui)[- ]ci)/);
// Promesse d'envoi d'une photo (seulement tenue si une photo part réellement avec le message).
const PHOTO_PROMISE = r(/\b(?:je (?:te |t')(?:la |l'|les |en )?(?:r?envoie|montre)(?! (?:des |un |plein de |gros )?(?:bisous?|c[aâ]lins?|kiss|baisers?|gros bisous))|je (?:la |l'|les )(?:te )?(?:r?envoie|montre)|je vais (?:te |t')?(?:la |l'|les |en )?(?:r?envoyer|montrer)|j'y pense|je m'en occupe|je te pr[ée]pare (?:une|un|des|quelque)|[çc]a arrive (?:tr[eè]s )?(?:bient[ôo]t|vite|tout de suite)|[çc]a vaut le coup d'attendre|(?:tout de suite|juste apr[eè]s|dans (?:une|deux|2|5|quelques) (?:minutes?|secondes?|min|sec))(?=[^.!?]*$))/);
// Promesse d'envoi explicite (« je t'envoie ça », « je t'en envoie une », « ti mando la foto », « I'll send you one ») :
// le personnage ne peut rien envoyer d'autre que du texte ou un média réel joint par le système.
// Faux sans média joint, même si la conversation n'a pas été reconnue comme « parlant de photo ». Bisous, câlins, courage… exclus.
const NOT_MEDIA = String.raw`(?:un |une |des |plein de |gros |mille |tous mes |toutes mes )?(?:bisous?|c[aâ]lins?|kiss|baisers?|courage|force|pens[ée]es?|ondes|c(?:œ|oe)urs?|love|tendresse|douceur|[ée]nergie|good vibes|hugs?|kisses?|baci|besos?)`;
const STRONG_PROMISE = new RegExp(String.raw`(?:\bje (?:te |t')(?:la |l'|les )?(?:r?envoie|montre)(?! ${NOT_MEDIA})(?= (?:[çc]a|une?|la|le|les|celle|celui|tout de suite|direct|maintenant|alors|vite|de suite|toute?|quelque chose|un (?:petit )?truc)\b)|\bje (?:te |t')en (?:r?envoie|montre)\b(?! ${NOT_MEDIA})|\bje (?:te |t')(?:la |l'|les )?(?:r?envoie|montre)\s*(?:[🤭😘🥰😊📸😉💕❤️]|$)|\bj'(?:r?envoie) (?:la|une|ma|les|mes|des|cette|celle)\b[^.!?\n]{0,20}\b(?:photos?|pics?|images?|selfies?|vid[ée]os?)|\b(?:ti|te) (?:la |le |lo )?mando|\beccol[ao]\b|\b(?:ti mando|te mando|te env[ií]o|i(?:'ll| will) send|sending you|let me send|here(?:'s| is) (?:my|a|the) (?:photo|pic|picture|selfie))\b(?! ${NOT_MEDIA}))`, "iu");

// Affirmer que la personne a reçu la photo (jamais sans confirmation de sa part).
const RECEIPT = r(/\b(?:tu (?:l'as|les as) (?:bien |d[ée]j[àa] )?(?:re[çc]ue?s?|eue?s?|vue?s?)|tu as (?:bien )?re[çc]u (?:la|ma|les|mes)|elle est (?:bien )?(?:partie|arriv[ée]e)|donc tu l'as)\b/);
const PHOTO_NOUN = r(/\b(?:photos?|selfies?|images?|pics?|aper[çc]us?|vid[ée]os?|contenus?|surprises?)\b/);
// Parler d'un aperçu comme déjà vu (« j'espère que mon petit aperçu t'a plu ») : vrai seulement si un média est réellement parti.
const PREVIEW_REF = r(/\b(?:j'esp[eè]re que (?:mon|ma|mes) (?:petit |petite |petits |petites )?(?:aper[çc]us?|photos?|selfies?) (?:t'a|t'ont) plu|tu as (?:bien )?aim[ée] (?:mon|ma|mes) (?:petit |petite )?(?:aper[çc]u|photo|selfie)s?)\b/);

/** Types d'affirmations photo contenues dans un texte (utilisé aussi pour relire l'historique). */
export function photoClaimKinds(text: string, photoContext: boolean): ClaimKind[] {
  const out = new Set<ClaimKind>();
  for (const s of sentences(String(text || "").replace(/[’`]/g, "'"))) {
    const low = s.toLowerCase();
    if (CLAIMS.find((c) => c.kind === "photo_sent")!.re.test(low)) out.add("photo_sent");
    if (photoContext && PHOTO_DEICTIC.test(low)) out.add("photo_sent");
    if ((photoContext || PHOTO_NOUN.test(low)) && PHOTO_PROMISE.test(low)) out.add("photo_promise");
    if (STRONG_PROMISE.test(low)) out.add("photo_promise");
    if (!low.includes("?") && RECEIPT.test(low)) out.add("receipt_assumed");
    if (PREVIEW_REF.test(low)) out.add("preview_referenced");
  }
  return [...out];
}

// ---------- Messages vocaux ----------
// Le système n'envoie JAMAIS de vocal ni d'audio (aucun envoi sendVoice / sendAudio / video_note) : toute annonce,
// promesse ou référence à un vocal envoyé par le personnage est fausse par construction. Parler d'un vocal sans
// l'annoncer (« je n'envoie pas de vocaux », « ta voix est douce », « tu m'envoies un vocal ? ») reste permis.
const VOICE_NOUN = String.raw`(?:messages? vocal|messages vocaux|notes? vocales?|vocal|vocale|vocaux|audios?|enregistrements?|ma voix)`;
const VOICE_DET = String.raw`(?:un |une |le |la |mon |ma |ce |cet |cette |des |mes |les |l')(?:petit |petite |autre |nouveau |p'tit |vrai )?`;
const VOICE_CLAIM = r(new RegExp(String.raw`\b(?:je (?:viens de |vais |t'ai |te l'ai |vais te |te |t')?(?:te |t')?(?:r?envoie|r?envoyer|r?envoy[ée]e?|enregistre|enregistrer|enregistr[ée]e?|fais|faire|fait|laisse|laisser|laiss[ée]|pr[ée]pare|pr[ée]parer)\s+${VOICE_DET}${VOICE_NOUN}|j'(?:r?envoie|enregistre|ai (?:r?envoy[ée]|enregistr[ée]|fait|laiss[ée]|pr[ée]par[ée]))\s+${VOICE_DET}${VOICE_NOUN}|(?:voil[àa]|voici|tiens)\b[^.!?\n]{0,25}\b${VOICE_NOUN}|(?:[ée]coute|tu as [ée]cout[ée]|t'as [ée]cout[ée]|tu as entendu|t'as entendu|tu as (?:bien )?re[çc]u|t'as re[çc]u)\s+(?:mon|le|ce|mes|les|ma)\s+(?:petit |petite |dernier )?(?:vocal|vocaux|audio|message vocal|note vocale|enregistrement|voix)|entends ma voix|(?:tu (?:trouves|aimes|as aim[ée]|entends)|si tu entends|tu l'entends)(?: bien)? ma voix|ti mando (?:un|il) (?:vocale|audio)|eccoti (?:il|un) vocale|te (?:mando|env[ií]o) un (?:audio|vocal)|here(?:'s| is) (?:a|my) voice|(?:i'll|i will|let me) send (?:you )?a voice|sending (?:you )?a voice)\b`, ""));
// Micro, casque ou haut-parleur présentés comme un envoi (« Tiens 🎤 », « écoute 🎧 », « rien que pour toi 🎙️ »).
const VOICE_EMOJI_CLAIM = new RegExp(String.raw`(?:^|[\s,])(?:tiens|voil[àa]|voici|[ée]coute(?: [çc]a| bien| ceci)?|pour toi|rien que pour toi|c'est parti|j'enregistre)\b[^.!?\n]{0,25}[🎤🎙🎧🔊📢]`, "iu");
// Un message qui n'est qu'un micro (« 🎤 ») : tout le message, pas une phrase (« Je t'écoute. 🎧 » reste permis).
const MIC_ONLY = /^[\s🎤🎙️]+$/u;
// « Écoute ça 😘 » tout seul est une annonce ; « écoute ça : hier j'ai… » est une histoire.
const LISTEN_ALONE = /^(?:alors |bon |ok |allez |tiens,? )?[ée]coute(?:[- ]moi)? (?:[çc]a|ceci|bien [çc]a)[\s!.…😘🤭😉😊🥰💕❤️🎶🎵]*$/iu;
// Dans une conversation où la personne demande un vocal : « voilà », « tiens », « c'est en route », « je te l'envoie » l'annoncent.
const VOICE_DEICTIC = r(/(?:^(?:re)?voil[àa]\b|^voici\b|^tiens\b|^[ée]coute (?:[çc]a|bien|ceci)\b|\bc'est (?:en route|parti)\b|\bje (?:te |t')(?:l'|le |la )?(?:r?envoie|enregistre|fais)\b|\bje (?:l'|le )(?:enregistre|r?envoie)\b|\btu (?:l'|le )as (?:bien )?(?:re[çc]u|entendu|[ée]cout[ée])\b|[🎤🎙🎧])/);
// La personne parle d'un vocal (le demande, en parle, en a envoyé un) — « ta voix » seule (compliment) ne suffit pas.
const VOICE_TALK = r(/(?:\b(?:vocal|vocale|vocaux|audio|audios|note vocale|message vocal)\b|\b(?:entendre|[ée]couter) ta voix\b|^\[(?:message vocal|audio)\]$)/);
/** La conversation porte sur un vocal (textes du contact). */
export function voiceTalk(texts: string[]): boolean {
  return texts.some((t) => VOICE_TALK.test(String(t || "").replace(/[’`]/g, "'").trim()));
}
/** Annonce, promesse ou référence à un vocal envoyé par le personnage (toujours faux : aucun vocal ne part). */
export function voiceClaim(text: string, voiceContext: boolean): boolean {
  if (MIC_ONLY.test(String(text || ""))) return true;
  for (const s of sentences(String(text || "").replace(/[’`]/g, "'"))) {
    const low = s.toLowerCase();
    if (VOICE_CLAIM.test(low) || VOICE_EMOJI_CLAIM.test(low) || LISTEN_ALONE.test(low)) return true;
    if (voiceContext && VOICE_DEICTIC.test(low)) return true;
  }
  return false;
}
// Vidéo annoncée avec un émoji (« Tiens 🎥 ») ou promise (« je te fais une petite vidéo ») : vraie seulement si une vidéo part.
const VIDEO_CLAIM = new RegExp(String.raw`^(?:alors |bon |et |allez )?(?:tiens|voil[àa]|voici|regarde|pour toi|rien que pour toi)\b[^.!?\n]{0,15}[🎥📹🎬📽]|\bje (?:te |t')(?:fais|filme|tourne|enregistre|pr[ée]pare) (?:une |un |ma )?(?:petite |petit )?(?:vid[ée]o|clip)|\bje vais (?:te |t')?(?:faire|filmer|tourner|enregistrer|pr[ée]parer) (?:une |un )?(?:petite |petit )?(?:vid[ée]o|clip)|\bj'(?:enregistre|filme|tourne) (?:une |un )?(?:petite |petit )?(?:vid[ée]o|clip)`, "iu");

export type ClaimContext = {
  photoAttached: boolean;     // le texte part comme légende d'une photo réellement envoyée
  videoAttached: boolean;
  linkInThisMessage: boolean; // le message contient lui-même le lien (offre déterministe)
  paymentConfirmed: boolean;
  realSendFailure: boolean;   // un échec Telegram réel vient d'avoir lieu
  photoContext?: boolean;     // la conversation porte sur une photo : « voilà », « tiens » désignent une photo
  receiptConfirmed?: boolean; // la personne vient de confirmer avoir reçu la photo
  realMediaSent?: boolean;    // un média est réellement parti (confirmé par Telegram) et la personne n'a pas dit ne rien avoir reçu
  callContext?: boolean;      // la personne demande un appel / une rencontre : toute acceptation ou excuse est fausse
  voiceContext?: boolean;     // la personne parle d'un vocal : « voilà », « tiens », « je te l'envoie » l'annoncent
  sellable?: Sellable;        // produits et prix réellement en vente (catalogue actif) : rien d'autre n'est proposé
};
// Réponses vues en production à « je peux t'appeler ? » : « Pourquoi pas, ça me va », « on peut faire un appel vocal ici »,
// « je n'ai pas entendu », « j'étais pas branchée », « pas de caméra… juste des voix ». Le personnage n'appelle jamais.
const CALL_ACCEPT = new RegExp(String.raw`\b(?:pourquoi pas|[çc]a me va|avec plaisir|carr[ée]ment|on (?:peut|pourrait|va) (?:faire|essayer|s'appeler)|tu veux qu'on (?:essaie|s'appelle)|appel (?:vocal|vid[ée]o) ici|je (?:n'ai|n'avais) pas (?:entendu|vu)|(?:pas|plus) branch[ée]e|j'[ée]tais (?:occup[ée]e|pas l[àa])|pas de cam[ée]ra|juste des (?:photos et des )?voix|on se (?:voit|retrouve)|je (?:serai|suis) dispo)\b`, "iu");
export type ClaimResult = { text: string; violations: ClaimKind[] };

/** Teaser d'un envoi : « un petit bonus spécial pour toi », « une surprise rien que pour toi », « ton cadeau ». */
const GIFT_TEASER = /\b(?:bonus|cadeaux?|surprises?|r[ée]compenses?|gâteries?)\b[^.!?]{0,40}(?:pour toi|rien que|juste pour|sp[ée]cial)|\b(?:ton|ta|tes) (?:petit |petite )?(?:bonus|cadeau|surprise|r[ée]compense)\b/iu;

function sentences(t: string): string[] {
  return t.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

export function validateClaims(text: string, c: ClaimContext): ClaimResult {
  const violations = new Set<ClaimKind>();
  const allowed = (k: ClaimKind) =>
    (k === "photo_sent" && c.photoAttached) || (k === "video_sent" && c.videoAttached) ||
    (k === "link_sent" && c.linkInThisMessage) || (k === "payment_received" && c.paymentConfirmed) ||
    (k === "network_issue" && c.realSendFailure) ||
    (k === "photo_promise" && c.photoAttached) || (k === "receipt_assumed" && !!c.receiptConfirmed) ||
    (k === "preview_referenced" && (c.photoAttached || !!c.realMediaSent));
  // Les marqueurs « [photo] », « <image> », « ![](…) » ne sont jamais un vrai média : toujours retirés.
  let src = String(text || "");
  const stripped = src.replace(/\[\s*(?:photo|image|selfie|vid[eé]o|video|picture|pic|aper[çc]u)[^\]]{0,40}\]|<\s*(?:photo|image|selfie|vid[eé]o)\s*\/?>|!\[[^\]]*\]\([^)]*\)/giu, "");
  if (stripped !== src) { violations.add("photo_sent"); src = stripped; }
  // « [message vocal] », « [audio] » recopiés : jamais un vrai vocal.
  const noVoiceTag = src.replace(/\[\s*(?:message vocal|vocal|audio|note vocale)[^\]]{0,40}\]/giu, "");
  if (noVoiceTag !== src) { violations.add("voice_sent"); src = noVoiceTag; }
  const kept = sentences(src).filter((s) => {
    let ok = true;
    for (const cl of CLAIMS) if (cl.re.test(s) && !allowed(cl.kind)) { violations.add(cl.kind); ok = false; }
    for (const k of photoClaimKinds(s, !!c.photoContext)) if (!allowed(k)) { violations.add(k); ok = false; }
    if (CONTACT_DETAILS.test(s.replace(/https?:\/\/\S+/g, ""))) { violations.add("contact_details"); ok = false; }
    if (c.callContext && CALL_ACCEPT.test(s.replace(/[’`]/g, "'"))) { violations.add("call"); ok = false; }
    if (voiceClaim(s, !!c.voiceContext)) { violations.add("voice_sent"); ok = false; }
    if (!c.videoAttached && VIDEO_CLAIM.test(s.replace(/[’`]/g, "'"))) { violations.add("video_sent"); ok = false; }
    // « délivré / débloqué » n'est jamais affirmé par l'IA : la livraison est un fait système.
    return ok;
  });
  // Annonce de média retirée : la phrase « cadeau / bonus / surprise pour toi » qui l'accompagnait annonçait ce même
  // média, qui ne part pas. Elle est retirée aussi (sinon le contact attend quelque chose qui n'arrivera pas).
  const media0 = c.photoAttached || c.videoAttached;
  const mediaBlocked = ["photo_sent", "photo_promise", "video_sent", "voice_sent", "preview_referenced"].some((k) => violations.has(k as ClaimKind));
  if (!media0 && mediaBlocked) {
    for (let i = kept.length - 1; i >= 0; i--) if (GIFT_TEASER.test(kept[i])) { kept.splice(i, 1); violations.add("photo_promise"); }
  }
  // Offre inventée (produit ou prix absent du catalogue actif) ou préparation annoncée sans média réel :
  // tout le message est écarté (le reste s'appuie dessus : « reste patient », « tu vas adorer »).
  const media = c.photoAttached || c.videoAttached;
  const invented = !!c.sellable && inventedOffer(src, c.sellable, { photo: c.photoAttached, video: c.videoAttached });
  const prep = !media && preparationClaim(src);
  if (invented) violations.add("offer_invented");
  if (prep) violations.add("prep_promise");
  if (invented || prep) return { text: "", violations: [...violations] };
  return { text: kept.join(" ").trim(), violations: [...violations] };
}

// Réponses de repli : factuelles, courtes, choisies pour ne pas répéter une réponse récente.
// Utilisées seulement quand le texte du modèle a été entièrement bloqué ou quand aucun modèle ne répond.
export const FALLBACKS: Record<string, string[]> = {
  whatsapp: ["Je préfère qu'on reste ici sur Telegram, c'est là que je réponds.", "Je reste sur Telegram, c'est plus simple pour moi.", "Ici sur Telegram c'est très bien, je n'utilise pas d'autre appli pour discuter."],
  call: ["Je ne fais pas d'appels, je reste ici par message.", "Pas d'appel de mon côté, je préfère qu'on s'écrive ici.", "Je ne peux pas appeler, mais je suis là pour discuter ici."],
  meeting: ["Je ne fais pas de rencontres, mes échanges restent en ligne, ici.", "Pas de rendez-vous en vrai pour moi, mais on peut continuer à discuter ici.", "Je reste en ligne, je ne rencontre personne en personne."],
  no_free_photo: ["Je n'ai pas de photo à t'envoyer pour l'instant, désolée.", "Là je ne peux pas t'envoyer de photo, désolée.", "Pas de photo de dispo pour l'instant."],
  no_voice: ["Je n'envoie pas de vocal, je reste à l'écrit ici 🙂", "Pas de vocal de mon côté, je préfère t'écrire.", "Je ne fais pas de vocaux, mais je suis là pour discuter par message."],
  no_video: ["Je n'envoie pas de vidéo ici.", "Pas de vidéo de mon côté sur Telegram.", "Les vidéos, je n'en partage pas ici."],
  identity: ["Je suis une créatrice virtuelle, et je me fais aider par une IA pour te répondre 🙂", "Pour être transparente : je suis une créatrice virtuelle, mes réponses sont écrites avec l'aide d'une IA.", "Je suis un personnage virtuel, avec une IA qui m'aide à répondre. Ça ne m'empêche pas d'aimer discuter avec toi 🙂"],
  generic: ["Je ne suis pas sûre de t'avoir bien compris, tu parles de quoi ?"],
  photo_not_sent: ["Tu as raison, elle n'est pas partie, désolée. Je ne t'ai rien envoyé pour l'instant.", "Non, rien n'est parti de mon côté, désolée.", "Elle n'est pas partie, désolée : je ne peux pas te l'envoyer pour l'instant."],
  // Une vraie photo est déjà partie plus tôt : on ne dit jamais « je ne t'ai rien envoyé ».
  no_other_photo: ["Je n'ai pas d'autre photo à t'envoyer pour l'instant, désolée.", "Pas d'autre photo de dispo pour l'instant, désolée.", "Là je ne peux pas t'en envoyer une autre, désolée."],
  not_received_handoff: ["Je suis désolée, ça ne marche pas comme prévu. Je préfère vérifier avant de te promettre quoi que ce soit, je reviens vers toi.", "Désolée pour ça. Je vérifie ce qui se passe de mon côté avant de te promettre quoi que ce soit."],
  photo_failed_final: ["Elle ne veut pas partir de mon côté, désolée. Je regarde ça et je reviens vers toi."],
  stars_open: ["Je te l'ai mise juste au-dessus 🙂", "Elle est juste au-dessus si tu veux 🙂"],
  all_seen: ["Je t'ai déjà montré mes petits aperçus disponibles pour l'instant 🤭", "Tu as déjà vu tous mes petits aperçus du moment 🤭", "Là tu as déjà tout vu de ce que je peux montrer gratuitement 🤭"],
  daily_used: ["Je t'en ai déjà envoyé une aujourd'hui 🤭", "Une petite photo par jour, et tu as déjà eu la tienne aujourd'hui 😉", "Tu as déjà eu ton petit aperçu du jour 🤭"],
  photo_failed: ["Oups, ma photo n'est pas passée, je réessaie 🤍"],
  purchase_claimed: ["Je regarde ça et je reviens vers toi, rien n'apparaît encore de mon côté.", "Je vérifie de mon côté avant tout, je te redis."],
};
export function pickFallback(kind: keyof typeof FALLBACKS, recentAi: string[]): string {
  const opts = FALLBACKS[kind] ?? FALLBACKS.generic;
  // Un texte fixe peut avoir été préfixé (« Tu as raison… ») : on compare par inclusion pour ne jamais le répéter.
  return opts.find((o) => !recentAi.some((x) => x.includes(o))) ?? opts[0];
}
/** Texte de secours écrit par le système lui-même (vrai par construction) : jamais une « annonce fausse ». */
export function isSystemFallback(text: string): boolean {
  const t = text.trim();
  return Object.values(FALLBACKS).some((opts) => opts.some((o) => t.includes(o)));
}
