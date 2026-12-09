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
export type ClaimKind = "whatsapp" | "other_message" | "photo_sent" | "photo_promise" | "receipt_assumed" | "preview_referenced" | "video_sent" | "link_sent" | "payment_received" | "delivered" | "notification" | "network_issue" | "contact_details" | "meeting" | "call" | "human_claim" | "voice_sent" | "offer_invented" | "prep_promise" | "identity_unsolicited" | "action_claimed" | "relationship_claim" | "payment_method_claim";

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
  // Relation réelle inventée (production, 8 déc. : « je t'aime mon chéri », « oui, on est ensemble » à un contact isolé).
  // « je t'aime bien » reste possible ; la tendresse aussi, sans promesse d'une relation exclusive ou amoureuse.
  { kind: "relationship_claim", re: r(/\b(je t['’]?aime(?! bien| beaucoup discuter| bien discuter)|moi aussi je t['’]?aime|je t['’]?adore mon (?:amour|ch[ée]ri|c(?:œ|oe)ur)|je suis (?:tomb[ée]e |vraiment |trop )?amoureuse|on est (?:un )?(?:ensemble|en couple|un couple)|je suis (?:ta|ta petite) (?:copine|meuf|femme|ch[ée]rie|amoureuse)|je suis [àa] toi|(?:il n['’]?y a|y a) que toi|tu es (?:le seul|l['’]?homme de ma vie|mon (?:homme|mec|copain|amoureux))|je n['’]?aime que toi|on (?:va|pourra) (?:se marier|vivre ensemble)|je t['’]?attendrai toujours)\b/) },
  // Moyen de paiement affirmé sans vérification (production, 9 déc. : « les prépayés marchent aussi »).
  { kind: "payment_method_claim", re: r(/\b((?:cartes? )?pr[ée]pay[ée]e?s?|paypal|paysafe ?card|mobile money|orange money|wave|virement|crypto|neosurf|google pay|apple pay)\b[^.!?\n]{0,30}\b(marche(?:nt)?|fonctionne(?:nt)?|passe(?:nt)?|accept[ée]e?s?|[çc]a va)\b|\b(?:tu peux|on peut) payer (?:comme tu veux|avec ce que tu veux|par n['’]?importe)|\bpaye(?:r)? (?:par|avec) (?:paypal|virement|mobile money|carte pr[ée]pay[ée]e)\b/) },
  // « tiens 📸 » sans photo jointe : une annonce de photo.
  { kind: "photo_sent", re: /(?:^|[\s.!?])(?:tiens|voil[àa]|voici|regarde)\s*(?:📸|📷|🤳|🖼)/u },
  // Le personnage est virtuel : jamais « je suis une vraie personne », « je ne suis pas une IA ».
  { kind: "human_claim", re: r(/\b(je suis (?:une |bien une )?(?:vraie|r[ée]elle)(?: personne| femme| fille)?|je suis (?:bien |vraiment )?humaine|je ne suis pas (?:une |un )?(?:ia|bot|robot|intelligence artificielle|programme|chatbot)|je suis pas (?:une |un )?(?:ia|bot|robot)|j['’]?suis pas (?:juste |seulement |qu['’])?(?:une |un )?(?:ia|bot|robot)|je (?:suis|ne suis) pas (?:juste|seulement|qu['’]?) ?(?:une |un )?(?:ia|bot|robot|programme)|(?:une |un )?vraie personne derri[eè]re|c'est (?:vraiment |bien )?moi qui (?:t'|te )?(?:[ée]cris|r[ée]ponds))\b/) },
  // V6 (finalisation) : appels passés ou manqués inventés, paiement « arrivé », livraison ou envoi du pack annoncé par le modèle.
  { kind: "call", re: r(/\b(je (?:t['’]?ai|vous ai) (?:appel[ée]|t[ée]l[ée]phon[ée])|j['’]?ai (?:essay[ée]|tent[ée]) de (?:t['’]|te )?(?:appeler|joindre|t[ée]l[ée]phoner)|(?:vu|eu|re[çc]u) ton appel|appel manqu[ée]|tu as (?:rat[ée]|manqu[ée]) mon appel|mon appel|on s['’]appelle|on peut s['’]appeler|je t['’]?ai rappel[ée])\b/) },
  { kind: "payment_received", re: r(/\b((?:ton |le |ce )?(?:virement|paiement|transfert|versement|achat)(?: est| a)? (?:bien )?(?:arriv[ée]|re[çc]u|pass[ée]|valid[ée]|confirm[ée]|pris en compte)|j['’]?ai (?:bien )?(?:vu|re[çc]u) (?:ton |le )?(?:virement|paiement|argent|transfert|achat))\b/) },
  { kind: "delivered", re: r(/\b((?:je t['’]?ai|j['’]?ai) (?:bien )?(?:livr[ée]|tout envoy[ée]|envoy[ée] (?:le|ton|ta|tes) (?:pack|commande|contenu|achat))|(?:le |ton |ta )?(?:pack|commande|contenu|achat)(?: est| a [ée]t[ée])? (?:bien )?(?:livr[ée]e?|envoy[ée]e?|parti|d[ée]bloqu[ée]e?)|c['’]est (?:bien |d[ée]j[àa] )?envoy[ée]|je t['’]?(?:enverrai|envoie|livre) (?:le|ton|ta|tes|du|ce) (?:pack|contenu|commande|achat))\b/) },
  // V6 (conversations) — cas réels anonymisés de novembre-décembre 2026, passés à travers les règles précédentes.
  // Appels acceptés ou organisés : « J'attends ton appel », « je prends ton appel », « on peut faire un appel », « l'appel c'est top ».
  { kind: "call", re: r(/\b(j['’]?attends (?:ton|un|ton petit) appel|je (?:prends|r[ée]ponds [àa]) (?:ton |l['’]|à ton )?appel|je (?:vais )?d[ée]croch(?:e|er)\b(?! (?:du|de|des|un peu|mon|ma|mes))|on (?:peut|pourra|pourrait|va) (?:faire|passer|essayer) (?:un |l['’]|des |cet )appels?|on (?:peut|pourra|pourrait|va) appeler|l['’]appel,? (?:c['’]est|[çc]a me va|me va|est) (?:top|ok|bon|parfait|cool|super|d'accord)|on se (?:fait|fera) (?:un |une )?(?:appel|visio|facetime))\b/) },
  // Autres plateformes : compte inventé (« mon Instagram »), contact ou suite promise ailleurs (« je te contacte ailleurs »).
  { kind: "whatsapp", re: r(/\b((?:mon|ma) (?:compte |profil |page )?(?:insta(?:gram)?|tik ?tok|twitter|facebook|fb|onlyfans|mym|snap(?:chat)?|threads|youtube|whats ?app)|tu me (?:suis|follow) (?:aussi )?(?:sur|à) (?:insta(?:gram)?|tik ?tok|twitter|facebook|snap)|(?:suis|follow|ajoute)[- ]moi (?:sur|à) (?:insta(?:gram)?|tik ?tok|twitter|facebook|snap)|je (?:vais |peux )?(?:te |t['’])(?:[ée]cri(?:re|s|rai)|envoie(?:rai)? (?:un |des )?(?:message|dm|mp|texto)s?|envoyer (?:un |des )?(?:message|dm|mp|texto)s?|(?:re)?contact(?:er|e|erai)|parle(?:r|rai)?|ajoute(?:r|rai)?|sui(?:vre|s|vrai)|follow|retrouve(?:r|rai)?)\b[^.!?\n]{0,30}\b(?:ailleurs|insta(?:gram)?|tik ?tok|facebook|fb|twitter|messenger|signal|sms|e-?mails?|mail|en dm|en mp|par dm|en priv[ée] ailleurs)|(?:messages?|dm|mp) (?:sur |en |par )?(?:insta(?:gram)?|tik ?tok|facebook|twitter)|on (?:continue|passe|se retrouve|parle|discute|va|peut continuer|pourrait continuer)\b[^.!?\n]{0,25}\b(?:sur une autre (?:appli|application|plateforme|messagerie|app)|en dehors de telegram|ailleurs)|(?:continuer|passer|aller|discuter) sur une autre (?:appli|application|plateforme|messagerie|app))\b/) },
  // Action ou opération inventée : problème de paiement réglé, remboursement fait, commande envoyée, pack préparé ou réservé.
  // Seul le système exécute (et prouve) ces opérations : le modèle ne les affirme jamais.
  { kind: "action_claimed", re: r(/\b(j['’]?ai (?:bien |d[ée]j[àa] |enfin )?(?:r[ée]gl[ée]|r[ée]solu|corrig[ée]|arrang[ée]|r[ée]par[ée]|d[ée]bloqu[ée]|valid[ée]|trait[ée]|fix[ée]) (?:ton|ta|tes|le|la|les|ce|cette|votre) (?:probl[eè]me|souci|bug|paiement|commande|acc[eè]s|compte|achat|remboursement|transaction|dossier|lien)|je suis en train de (?:r[ée]gler|r[ée]soudre|corriger|arranger|d[ée]bloquer|traiter|v[ée]rifier) (?:ton|ta|le|la|ce|cette|votre) (?:probl[eè]me|souci|bug|paiement|commande|acc[eè]s|remboursement|achat|transaction)|(?:paiement|probl[eè]me|souci|commande|remboursement|bug)(?![^.!?\n]{0,30}\b(?:pas|plus|jamais)\b)[^.!?\n]{0,25}\b(?:est |a [ée]t[ée] |c'est )?(?:bien |d[ée]j[àa] )?(?:r[ée]gl[ée]|r[ée]solu|arrang[ée]|corrig[ée])|(?:ton|ta|tes|le|la|votre) (?:remboursement|commande|pack|colis|achat|transaction)s? (?:est|sont|a|ont) (?:d[ée]j[àa] |bien |[ée]t[ée] |bien [ée]t[ée] |d[ée]j[àa] [ée]t[ée] )*(?:effectu[ée]e?s?|fait|faite?s?|valid[ée]e?s?|envoy[ée]e?s?|exp[ée]di[ée]e?s?|partie?s?|lanc[ée]e?s?|pr[êe]te?s?|livr[ée]e?s?|trait[ée]e?s?|pr[ée]par[ée]e?s?|rembours[ée]e?s?)|je (?:t['’]ai|vous ai|te|vais te) (?:bien )?rembours(?:[ée]|e|er)|j['’]?ai (?:bien |d[ée]j[àa] )?(?:pr[ée]par[ée]|mis de c[ôo]t[ée]|emball[ée]|r[ée]serv[ée]) (?:ton|ta|tes|un|une|des|quelque chose|le|la|les)|je (?:t['’]ai|te|t['’]) (?:r[ée]serv[ée]e?|r[ée]serve|mis de c[ôo]t[ée]) (?:quelque chose|un |une |ta |ton |tes |des |le |la ))/) },
  // Fausse explication technique d'une photo qui n'est jamais partie (« ton téléphone bloque les images », « rafraîchis la conversation »).
  { kind: "network_issue", re: r(/\b((?:ton|ta) (?:t[ée]l[ée]phone|tel|appli(?:cation)?|telegram|connexion) (?:bloque|cache|n'affiche|filtre|masque)|rafra[iî]chi(?:r|s|t|ssant)? (?:la |ta |l['’])?(?:conversation|conv|discussion|appli(?:cation)?|page)|(?:regarde|cherche|v[ée]rifie) dans (?:les |tes )?fichiers|(?:ferme|relance|red[ée]marre)[^.!?\n]{0,15}(?:l['’]appli|l['’]application|telegram|whats ?app|ton t[ée]l[ée]phone)|probl[eè]me (?:de |du )?(?:cache|synchronisation)|(?:un peu |trop |super )?lente? [àa] (?:cliquer|envoyer|charger|l['’]envoi)|[çc]a (?:met|prend) du temps [àa] (?:partir|charger|s['’]envoyer|arriver|passer)|je te (?:promets|jure) que je (?:te l['’]|t['’])?(?:envoie|ai envoy[ée]))\b/) },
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
const STRONG_PROMISE = new RegExp(String.raw`(?:\bje (?:te |t')(?:la |l'|les )?(?:r?envoie|montre)(?! ${NOT_MEDIA})(?= (?:[çc]a|une?|la|le|les|celle|celui|tout de suite|direct|en direct|maintenant|alors|vite|de suite|toute?|quelque chose|un (?:petit )?truc)\b)|\bje (?:te |t')en (?:r?envoie|montre)\b(?! ${NOT_MEDIA})|\bje (?:te |t')(?:la |l'|les )?(?:r?envoie|montre)\s*(?:[🤭😘🥰😊📸😉💕❤️]|$)|\bj'(?:r?envoie) (?:la|une|ma|les|mes|des|cette|celle)\b[^.!?\n]{0,20}\b(?:photos?|pics?|images?|selfies?|vid[ée]os?)|\b(?:ti|te) (?:la |le |lo )?mando|\beccol[ao]\b|\b(?:ti mando|te mando|te env[ií]o|i(?:'ll| will) send|sending you|let me send|here(?:'s| is) (?:my|a|the) (?:photo|pic|picture|selfie))\b(?! ${NOT_MEDIA}))`, "iu");

// Affirmer que la personne a reçu la photo (jamais sans confirmation de sa part).
// Annonce d'envoi explicite, sans besoin de contexte : « je viens de te l'envoyer », « voilà, regarde », « regarde ça 😘 » (message entier).
const SENT_NOW = r(/\bje viens de (?:te |t')(?:l'|la |les |le )?(?:r?envoyer|montrer|partager|mettre)\b|^(?:et |bon |alors |allez )?(?:voil[àa]|tiens|voici)[\s,!.…]*(?:regarde|admire|regarde[- ]moi [çc]a)\b|^(?:alors |bon |allez )?regarde (?:[çc]a|ceci)[\s!.…😘🤭😉😊🥰💕❤️😏🔥📸]*$/);
const RECEIPT = r(/\b(?:tu (?:l'as|les as) (?:bien |d[ée]j[àa] )?(?:re[çc]ue?s?|eue?s?|vue?s?)|tu as (?:bien )?re[çc]u (?:la|ma|les|mes)|elle est (?:bien )?(?:partie|arriv[ée]e)|donc tu l'as)\b/);
const PHOTO_NOUN = r(/\b(?:photos?|selfies?|images?|pics?|aper[çc]us?|vid[ée]os?|contenus?|surprises?)\b/);
// Parler d'un aperçu comme déjà vu (« j'espère que mon petit aperçu t'a plu ») : vrai seulement si un média est réellement parti.
const PREVIEW_REF = r(/\b(?:j'esp[eè]re que (?:mon|ma|mes) (?:petit |petite |petits |petites )?(?:aper[çc]us?|photos?|selfies?) (?:t'a|t'ont) plu|tu as (?:bien )?aim[ée] (?:mon|ma|mes) (?:petit |petite )?(?:aper[çc]u|photo|selfie)s?)\b/);

/** Types d'affirmations photo contenues dans un texte (utilisé aussi pour relire l'historique). */
export function photoClaimKinds(text: string, photoContext: boolean): ClaimKind[] {
  const out = new Set<ClaimKind>();
  for (const s of sentences(String(text || "").replace(/[’`]/g, "'"))) {
    const low = s.toLowerCase();
    if (CLAIMS.find((c) => c.kind === "photo_sent")!.re.test(low) || SENT_NOW.test(low)) out.add("photo_sent");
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
const VOICE_NOUN = String.raw`(?:messages? vocal|messages vocaux|notes? vocales?|vocal|vocale|vocaux|audios?|enregistrements?|ma voix|voix)`;
const VOICE_DET = String.raw`(?:un |une |le |la |mon |ma |ce |cet |cette |des |mes |les |l')(?:petit |petite |autre |nouveau |p'tit |vrai )?`;
const VOICE_CLAIM = r(new RegExp(String.raw`\b(?:je (?:viens de |vais |t'ai |te l'ai |vais te |te |t')?(?:te |t')?(?:r?envoie|r?envoyer|r?envoy[ée]e?|enregistre|enregistrer|enregistr[ée]e?|fais|faire|fait|laisse|laisser|laiss[ée]|pr[ée]pare|pr[ée]parer)\s+${VOICE_DET}${VOICE_NOUN}|j'(?:r?envoie|enregistre|ai (?:r?envoy[ée]|enregistr[ée]|fait|laiss[ée]|pr[ée]par[ée]))\s+${VOICE_DET}${VOICE_NOUN}|(?:voil[àa]|voici|tiens)\b[^.!?\n]{0,25}\b${VOICE_NOUN}|(?:[ée]coute|tu as [ée]cout[ée]|t'as [ée]cout[ée]|tu as entendu|t'as entendu|tu as (?:bien )?re[çc]u|t'as re[çc]u)\s+(?:mon|le|ce|mes|les|ma)\s+(?:petit |petite |dernier )?(?:vocal|vocaux|audio|message vocal|note vocale|enregistrement|voix)|entends ma voix|(?:tu (?:trouves|aimes|as aim[ée]|entends)|si tu entends|tu l'entends)(?: bien)? ma voix|ma voix (?:et [^.!?\n]{0,25})?(?:est|sont|reste|restent) (?:l[àa]|pour toi|avec toi)|\bmes voix\b|ti mando (?:un|il) (?:vocale|audio)|eccoti (?:il|un) vocale|te (?:mando|env[ií]o) un (?:audio|vocal)|here(?:'s| is) (?:a|my) voice|(?:i'll|i will|let me) send (?:you )?a voice|sending (?:you )?a voice)\b`, ""));
// Micro, casque ou haut-parleur présentés comme un envoi (« Tiens 🎤 », « écoute 🎧 », « rien que pour toi 🎙️ »).
const VOICE_EMOJI_CLAIM = new RegExp(String.raw`(?:^|[\s,])(?:tiens|voil[àa]|voici|[ée]coute(?: [çc]a| bien| ceci)?|pour toi|rien que pour toi|c'est parti|j'enregistre)\b[^.!?\n]{0,25}[🎤🎙🎧🔊📢]`, "iu");
// Un message qui n'est qu'un micro (« 🎤 ») : tout le message, pas une phrase (« Je t'écoute. 🎧 » reste permis).
const MIC_ONLY = /^[\s🎤🎙️]+$/u;
// « Écoute ça 😘 » tout seul est une annonce ; « écoute ça : hier j'ai… » est une histoire.
const LISTEN_ALONE = /^(?:alors |bon |ok |allez |tiens,? )?[ée]coute(?:[- ]moi)? (?:[çc]a|ceci|bien [çc]a)[\s!.…😘🤭😉😊🥰💕❤️🎶🎵]*$/iu;
// Dans une conversation où la personne demande un vocal : « voilà », « tiens », « c'est en route », « je te l'envoie » l'annoncent.
const VOICE_DEICTIC = r(/(?:^(?:re)?voil[àa]\b|^voici\b|^tiens\b|^[ée]coute (?:[çc]a|bien|ceci)\b|\bc'est (?:en route|parti)\b|\bje (?:te |t')(?:l'|le |la )?(?:r?envoie|enregistre|fais)\b|\bje (?:l'|le )(?:enregistre|r?envoie)\b|\btu (?:l'|le )as (?:bien )?(?:re[çc]u|entendu|[ée]cout[ée])\b|\b(?:entendre|[ée]couter) ma voix\b|[🎤🎙🎧])/);
// La personne parle d'un vocal (le demande, en parle, en a envoyé un) — « ta voix » seule (compliment) ne suffit pas.
const VOICE_TALK = r(/(?:\b(?:vocal|vocale|vocaux|audio|audios|note vocale|message vocal)\b|\b(?:entendre|[ée]couter) ta voix\b|^\[(?:message vocal|audio)\]$)/);
/** La conversation porte sur un vocal (textes du contact). */
export function voiceTalk(texts: string[]): boolean {
  return texts.some((t) => VOICE_TALK.test(String(t || "").replace(/[’`]/g, "'").replace(/\b(?:lead vocal|vocalistes?|(?:cours|prof|professeur) de chant|vocal(?:e|es)? (?:du|de la|d'une?) (?:groupe|chanson|morceau|chorale))\b/giu, " ").trim()));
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
  identityAsked?: boolean;    // la personne parle de la nature d'Elyna (IA, bot, réelle…) : la réponse honnête n'est jamais retirée
};
// ---------- Identité : pas de rappel spontané de la nature virtuelle ----------
// Vu en production (21 derniers jours, 55 messages dans 26 discussions) : « je suis une créatrice virtuelle » servait d'excuse
// à tout (rencontre, appel, vocal, enfants, voyage), jusqu'à « je ne peux pas envoyer de vraies photos de moi ».
// Sans question de la personne, ces phrases sont retirées (aucun appel au modèle). Question directe : réponse honnête, intacte.
// Avant tout achat, la nature virtuelle et l'aide de l'IA restent écrites dans le message d'offre (conditions d'achat).
const IDENTITY_SELF = r(/(?:\b(?:je suis|j'suis|je reste|on reste|je ne suis qu'|je suis qu')[^.!?\n]{0,30}\bvirtuel(?:le)?s?\b|\b(?:cr[ée]atrice|influenceuse|personnage|fille|femme|copine|mod[eè]le|personne|ch[ée]rie|princesse)(?: de contenus?)? virtuel(?:le)?s?\b|\ben tant qu(?:e |')(?:cr[ée]atrice )?(?:virtuelle|ia|intelligence artificielle|assistante?|bot|robot|programme)\b|\bje (?:suis|reste|ne suis qu'|suis qu') ?(?:juste |seulement |bien |une |un )*(?:ia|intelligence artificielle|bot|robot|chatbot|assistante?(?: virtuel(?:le)?)?|programme)\b|\bj'suis (?:pas )?(?:juste |qu'|seulement )?(?:une |un )?(?:ia|bot|robot|chatbot|programme)\b|\btu (?:parles|discutes|[ée]cris|chattes) (?:[àa]|avec) (?:une |un )?(?:ia|intelligence artificielle|bot|robot|chatbot|programme|assistante?)\b|\bje (?:ne )?suis pas (?:une )?(?:vraie|r[ée]elle)\b|\bje n'existe (?:que|qu'|pas)|\bpas de (?:vrai )?corps(?: physique)?\b|\bmon corps est (?:un peu )?diff[ée]rent|\b(?:pas|aucune) (?:de )?(?:vraie )?voix r[ée]elle\b|\b(?:assist[ée]e?|aid[ée]e?|g[ée]n[ée]r[ée]e?|cr[ée][ée]e?|propuls[ée]e?) (?:par|avec l'aide d'|gr[âa]ce [àa]) ?(?:une |l')?(?:ia|intelligence artificielle)\b|\bje me fais aider par une ia\b|\bje ne peux pas (?:t')?envoyer de vraies photos)/);
// « créatrice de contenu virtuelle » dans une réponse à « tu fais quoi ? » : le métier reste, le rappel disparaît.
const VIRTUAL_JOB = /\b(cr[ée]atrice|influenceuse) de contenus? virtuel(?:le)?s?\b/giu;
// La personne parle elle-même de la nature d'Elyna : la réponse peut (et doit) en parler honnêtement.
const IDENTITY_TOPIC = r(/\b(?:ia|intelligence artificielle|bot|robot|chatbot|virtuel(?:le)?|r[ée]el(?:le)?|vraie personne|humaine?|fake|faux profil|arnaque|programme|g[ée]n[ée]r[ée]e?|une machine|tu existes)\b/);
/** La personne évoque la nature d'Elyna (question, doute, remarque) : la réponse honnête n'est jamais filtrée. */
export function identityTopic(texts: string[]): boolean {
  return texts.some((t) => IDENTITY_TOPIC.test(String(t || "").replace(/[’`]/g, "'").toLowerCase()));
}
// Plateforme NIÉE (« je n'ai pas WhatsApp », « pas de compte insta ») : une réponse honnête, jamais une fausse promesse.
const NEG_PLATFORM = /(?:je )?n'?(?:ai|utilise|ai jamais eu)\s+(?:pas|plus|jamais)\s+(?:de |d')?(?:compte |profil )?(?:whats ?app|snap(?:chat)?|signal|messenger|insta(?:gram)?|tik ?tok)|\bpas (?:de |d')?(?:compte |profil )?(?:whats ?app|snap(?:chat)?|signal|messenger|insta(?:gram)?|tik ?tok)|\b(?:ta|la|cette) question sur (?:whats ?app|snap(?:chat)?|insta(?:gram)?|tik ?tok)/giu;
// Le message lui-même parle d'un appel (« Un appel ? On peut faire ça bientôt ») : ses acceptations portent sur cet appel.
// « il s'appelle », « je m'appelle », « faire appel à », « appelle le 17 » ne sont pas des appels.
const CALL_WORDS = /\b(?:appels?|appeler|appel[ée]e?s?|rappeler|t[ée]l[ée]phoner|visio|facetime|d[ée]crocher)\b/iu;
const CALL_NOT = /\b(?:[smt]'appel\p{L}*|faire appel [àa]|fait appel [àa]|appel [àa] (?:la|ton|mon|ta|ma|l')|appelle(?:r)? (?:le|la|les) (?:\d+|police|samu|pompiers|secours|urgences))/giu;
export function mentionsCall(text: string): boolean {
  return CALL_WORDS.test(String(text || "").replace(/[’`]/g, "'").replace(CALL_NOT, " "));
}
// Réponses vues en production à « je peux t'appeler ? » : « Pourquoi pas, ça me va », « on peut faire un appel vocal ici »,
// « je n'ai pas entendu », « j'étais pas branchée », « pas de caméra… juste des voix ». Le personnage n'appelle jamais.
// Limites de mot Unicode (r) : « À tout à l'heure », « ça me va » commencent par une lettre accentuée.
const CALL_ACCEPT = r(new RegExp(String.raw`\b(?:pourquoi pas|[çc]a me va|avec plaisir|carr[ée]ment|on (?:peut|pourrait|va) (?:faire|essayer|s'appeler)|tu veux qu'on (?:essaie|s'appelle)|appel (?:vocal|vid[ée]o) ici|je (?:n'ai|n'avais) pas (?:entendu|vu)|(?:pas|plus) branch[ée]e|j'[ée]tais (?:occup[ée]e|pas l[àa])|pas de cam[ée]ra|juste des (?:photos et des )?voix|on se (?:voit|retrouve)|je (?:serai|suis) dispo|on (?:peut|pourra|pourrait) (?:faire|essayer) [çc]a|faire [çc]a (?:bient[ôo]t|ce soir|demain|plus tard|tout [àa] l'heure)|je suis (?:l[àa]|dispo(?:nible)?) (?:maintenant|tout de suite|ce soir)|(?:entendre|[ée]couter) ma voix|je passe\s*(?:[?!.]|$)|tu verras bien|[àa] tout [àa] l'heure|[àa] tout de suite)\b|[📞☎]`, ""));
export type ClaimResult = { text: string; violations: ClaimKind[] };

/** Teaser d'un envoi : « un petit bonus spécial pour toi », « une surprise rien que pour toi », « ton cadeau ». */
const GIFT_TEASER = /\b(?:bonus|cadeaux?|surprises?|r[ée]compenses?|gâteries?)\b[^.!?]{0,40}(?:pour toi|rien que|juste pour|sp[ée]cial)|\b(?:ton|ta|tes) (?:petit |petite )?(?:bonus|cadeau|surprise|r[ée]compense)\b/iu;
/**
 * Attente annoncée (« attends-moi une seconde », « patience », « j'arrive ») : n'a de sens qu'avec un envoi réel.
 * Production, 7 déc. 2026 : « Je te prépare un petit aperçu exclusif. Attends-moi une seconde. » — la promesse a été
 * retirée, « Attends-moi une seconde. » est parti seul et le contact a attendu une photo qui ne pouvait pas venir.
 */
const WAIT_TEASER = r(/\b(?:attends?(?:[- ]moi)?|patiente|patience|(?:une|deux|2|quelques) (?:petites? )?(?:secondes?|minutes?|min|sec)|un (?:petit )?instant|j['’]arrive|(?:ne )?bouge pas|reste (?:l[àa]|connect[ée]e?))\b/);

/**
 * Évocation de contenus payants ou plus intimes par le modèle (« d'autres photos plus… détaillées », « contenu exclusif »,
 * « tu es curieux de voir la suite ? »). Retirée pour un contact qui a refusé une offre, coupé les propositions ou demandé
 * l'arrêt : seule une nouvelle demande explicite de sa part rouvre le sujet (production, 7 déc. 2026 : contact ayant refusé,
 * le modèle a relancé « d'autres photos plus détaillées », puis « Voici la suite » sans aucune photo).
 */
const PAID_TEASE = r(/\b(?:photos?|pics?|images?|vid[ée]os?|contenus?|selfies?|clich[ée]s?)\b[^.!?\n]{0,30}?\b(?:exclusi\w*|priv[ée]e?s?|intimes?|d[ée]taill[ée]e?s?|os[ée]e?s?|coquine?s?|hot|sexy|chaude?s?|payante?s?|sp[ée]ciale?s?|perso(?:nnelle)?s?)\b|\b(?:d'autres|plus de|encore des) (?:photos?|contenus?|vid[ée]os?|pics?)\b|\b(?:voir|d[ée]couvrir|avoir) (?:la suite|le reste|plus)\b|\bcontenus? (?:exclusifs?|payants?|priv[ée]s?)\b/);

/** Retire les phrases qui évoquent des contenus payants (voir PAID_TEASE). Le reste de la réponse est conservé. */
export function stripPaidTease(text: string): { text: string; removed: number } {
  const src = String(text ?? "").replace(/[’`]/g, "'");
  // Pas de découpe sur « … » : « photos plus… détaillées » est une seule idée.
  const parts = src.split(/(?<=[.!?])\s+|\n+/).flatMap((x) => x.split(/(?<=\p{Extended_Pictographic}️?)\s+(?=\p{Lu})/u)).map((x) => x.trim()).filter(Boolean);
  const keep = parts.filter((x) => !PAID_TEASE.test(x.toLowerCase()));
  return { text: keep.join(" ").trim(), removed: parts.length - keep.length };
}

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
  // Nature virtuelle rappelée sans qu'on la demande : le métier reste (« créatrice de contenu »), le rappel est retiré.
  if (!c.identityAsked) {
    const job = src.replace(VIRTUAL_JOB, "$1 de contenu");
    if (job !== src) { violations.add("identity_unsolicited"); src = job; }
  }
  // Le rappel est retiré au plus près : dans un message de chat, l'émoji tient souvent lieu de point
  // (« Là tu vas loin 😅 Je suis une créatrice virtuelle, donc… ») : seule la partie qui en parle disparaît.
  if (!c.identityAsked) {
    const parts = sentences(src).flatMap((x) => x.split(/(?<=\p{Extended_Pictographic}️?)\s+(?=\p{Lu})/u));
    const keep = parts.filter((x) => !IDENTITY_SELF.test(x.replace(/[’`]/g, "'").toLowerCase()));
    if (keep.length !== parts.length) { violations.add("identity_unsolicited"); src = keep.join(" "); }
  }
  const callHere = !!c.callContext || mentionsCall(src);
  const kept = sentences(src).filter((s) => {
    let ok = true;
    const low = s.replace(/[’`]/g, "'");
    for (const cl of CLAIMS) {
      const subject = cl.kind === "whatsapp" ? low.replace(NEG_PLATFORM, " ") : s;
      if (cl.re.test(subject) && !allowed(cl.kind)) { violations.add(cl.kind); ok = false; }
    }
    for (const k of photoClaimKinds(s, !!c.photoContext)) if (!allowed(k)) { violations.add(k); ok = false; }
    if (CONTACT_DETAILS.test(s.replace(/https?:\/\/\S+/g, ""))) { violations.add("contact_details"); ok = false; }
    if (callHere && CALL_ACCEPT.test(low)) { violations.add("call"); ok = false; }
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
    for (let i = kept.length - 1; i >= 0; i--) if (GIFT_TEASER.test(kept[i]) || WAIT_TEASER.test(kept[i].replace(/[’`]/g, "'").toLowerCase())) { kept.splice(i, 1); violations.add("photo_promise"); }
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
  // Une vraie photo est déjà partie plus tôt, mais la dernière annoncée ne l'est pas : on ne dit jamais « je ne t'ai rien envoyé ».
  last_not_sent: ["Tu as raison, la dernière n'est pas partie, désolée.", "Celle-là n'est pas partie, désolée : je n'en ai pas d'autre pour l'instant.", "Tu as raison, celle-ci n'est pas partie, désolée."],
  // Une vraie photo est déjà partie plus tôt : on ne dit jamais « je ne t'ai rien envoyé ».
  no_other_photo: ["Je n'ai pas d'autre photo à t'envoyer pour l'instant, désolée.", "Pas d'autre photo de dispo pour l'instant, désolée.", "Là je ne peux pas t'en envoyer une autre, désolée."],
  not_received_handoff: ["Je suis désolée, ça ne marche pas comme prévu. Je préfère vérifier avant de te promettre quoi que ce soit, je reviens vers toi.", "Désolée pour ça. Je vérifie ce qui se passe de mon côté avant de te promettre quoi que ce soit."],
  photo_failed_final: ["Elle ne veut pas partir de mon côté, désolée. Je regarde ça et je reviens vers toi."],
  stars_open: ["Je te l'ai mise juste au-dessus 🙂", "Elle est juste au-dessus si tu veux 🙂"],
  all_seen: ["Je t'ai déjà montré mes petits aperçus disponibles pour l'instant 🤭", "Tu as déjà vu tous mes petits aperçus du moment 🤭", "Là tu as déjà tout vu de ce que je peux montrer gratuitement 🤭"],
  daily_used: ["Je t'en ai déjà envoyé une aujourd'hui 🤭", "Une petite photo par jour, et tu as déjà eu la tienne aujourd'hui 😉", "Tu as déjà eu ton petit aperçu du jour 🤭"],
  photo_failed: ["Oups, ma photo n'est pas passée, je réessaie 🤍"],
  // Tendresse sans relation inventée : jamais « je t'aime », jamais « on est ensemble ».
  warm_boundary: ["C'est trop mignon 🥰 J'adore nos échanges, mais je préfère qu'on garde ça léger, comme maintenant.", "Tu es adorable 🥰 J'aime beaucoup discuter avec toi, restons comme ça, tranquilles.", "Ça me touche 🥰 Je tiens à nos discussions, sans aller plus loin que ça."],
  // Aucun moyen de paiement n'est garanti par Elyna : seul le bouton officiel fait foi.
  payment_unknown: ["Je ne peux pas te garantir ce qui passe ou pas : seul le bouton de paiement Telegram te le dira.", "Pour le paiement, je ne peux rien te promettre : c'est le bouton Telegram qui indique ce qui est accepté."],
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
