// Offres réelles uniquement : le modèle ne propose jamais un produit, un prix ou une préparation qui n'existe pas.
// Vu en production (30 derniers jours) : « Pour un vocal juste pour toi, c'est 5€ aussi », « c'est 50€ pour une vidéo privée »,
// « C'est le pack exclusif », « un accès complet… pour un petit prix mensuel », « Je te prépare une vidéo encore plus douce…
// ça arrive », « Je suis en train de finaliser ta vidéo spéciale ». Rien de tout cela n'existait dans le catalogue actif.
// Les offres exactes (titre, prix, lien) sont envoyées par le système lui-même, jamais écrites par le modèle.
import { UB } from "./wordboundary.ts";

export type ProductKind = "photo" | "video" | "voice" | "pack" | "subscription" | "custom";
export type OfferLink = { title?: string | null; price_label?: string | null; description?: string | null };
export type CatalogMedia = { kind: "photo" | "video"; tier: "free" | "paid" };
export type Sellable = { kinds: ProductKind[]; prices: number[] };

const r = (x: RegExp) => new RegExp(x.source.replaceAll(String.raw`\b`, UB), "iu");
const norm = (t: string) => String(t ?? "").replace(/[’`]/g, "'").toLowerCase();

// Ce qu'un titre ou une description d'offre vend réellement.
const LINK_KIND: [ProductKind, RegExp][] = [
  ["voice", r(/\b(?:vocal|vocale|vocaux|audio)\b/)],
  ["video", r(/\b(?:vid[ée]os?|clips?)\b/)],
  ["pack", r(/\b(?:packs?|lots?|bundle)\b/)],
  ["subscription", r(/\b(?:abonnement|mensuel(?:le)?|vip)\b/)],
  ["custom", r(/\b(?:personnalis[ée]e?s?|sur mesure|custom)\b/)],
  ["photo", r(/\b(?:photos?|selfies?|clich[ée]s?|images?|pics?|nudes?)\b/)],
];
const PRICE_RE = /(\d+(?:[.,]\d{1,2})?)\s?(?:€|euros?\b|eur\b|\$|dollars?\b|usd\b|balles\b|stars?\b|[ée]toiles\b|⭐)|(?:€|\$)\s?(\d+(?:[.,]\d{1,2})?)/giu;
function prices(text: string): number[] {
  const out: number[] = [];
  for (const m of String(text ?? "").matchAll(PRICE_RE)) out.push(Number(String(m[1] ?? m[2]).replace(",", ".")));
  return out;
}

/** Produits et prix réellement en vente : offres actives (liens, Stars activées) et médias payants du catalogue. */
export function sellableFacts(links: OfferLink[], media: CatalogMedia[], stars: { title?: string | null; star_count?: number | null }[] = []): Sellable {
  const kinds = new Set<ProductKind>();
  const ps: number[] = [];
  const all: OfferLink[] = [...links, ...stars.map((s) => ({ title: s.title, price_label: s.star_count != null ? `${s.star_count} stars` : null }))];
  for (const l of all) {
    const t = norm(`${l.title ?? ""} ${l.description ?? ""}`);
    const found = LINK_KIND.filter(([, re]) => re.test(t)).map(([k]) => k);
    // Une offre sans type reconnaissable vend des photos (le seul média payant que le système livre par défaut).
    for (const k of found.length ? found : ["photo" as ProductKind]) kinds.add(k);
    ps.push(...prices(String(l.price_label ?? "")));
  }
  for (const m of media) if (m.tier === "paid") kinds.add(m.kind);
  return { kinds: [...kinds], prices: [...new Set(ps)] };
}

/** Consigne transmise au modèle : ce qui existe réellement, et rien d'autre. */
export function catalogGuidance(s: Sellable): string {
  const label: Record<ProductKind, string> = { photo: "photos", video: "vidéos", voice: "vocaux", pack: "packs", subscription: "abonnements", custom: "contenus personnalisés" };
  const have = s.kinds.map((k) => label[k]);
  const missing = (Object.keys(label) as ProductKind[]).filter((k) => !s.kinds.includes(k)).map((k) => label[k]);
  return `FAIT SYSTÈME (catalogue actif) : contenus payants qui existent réellement : ${have.length ? have.join(", ") : "aucun"}.` +
    (missing.length ? ` Il n'existe AUCUN ${missing.join(", ")} : n'en propose pas, n'en prépare pas, n'en promets pas.` : "") +
    " Ne donne jamais de prix toi-même : le système envoie les offres exactes quand on les demande.";
}

// Noms de produit dans une réponse (« appel vidéo » n'est pas un produit : traité par la règle des appels).
const KIND_NOUN: [ProductKind, RegExp][] = [
  ["voice", r(/\b(?:vocal|vocale|vocaux|audio|message vocal)\b/)],
  ["video", r(/\b(?:vid[ée]os?|clips?)\b/)],
  ["pack", r(/\bpacks?\b/)],
  ["subscription", r(/\b(?:abonnement|mensuel(?:le)?|espace (?:exclusif|vip|priv[ée])|acc[eè]s complet)\b/)],
  ["custom", r(/\b(?:personnalis[ée]e?s?|sur mesure|custom)\b/)],
];
// Ce qui fait d'une phrase une proposition commerciale.
const OFFER_CUE = r(/(?:\b(?:payant(?:e|s|es)?|prix|tarifs?|euros?|exclusi(?:f|fs|ve|ves|vit[ée])|priv[ée]e?s?|abonn[ée]s|d[ée]bloquer|acheter|achat|commander|offres?|pay(?:e|es|er|ant)|ch[eè]re?s?|co[uû]tent?)\b|€|\$|\b(?:rien que|juste) pour toi\b|\bje (?:te |t')(?:propose|fais|pr[ée]pare|r[ée]serve)\b|\bje vais (?:te |t')(?:faire|pr[ée]parer|proposer)\b|\b[çc]a te (?:tente|dit|pla[iî]t|int[ée]resse)\b|\btu (?:veux|voudrais|aimerais) (?:voir|que je|un |une |des )|\btu (?:prends|le prends|la prends)\b|\bje (?:partage|vends|propose) (?:des|mes)\b|\bpour (?:un|une|le|la) (?:petit |petite )?(?:prix|somme|tarif)\b)/);
// Refus ou constat : « je n'ai pas de vidéo », « pas de vocal », « je ne vends pas de pack ».
const NEGATION = r(/\b(?:pas d[e']|pas (?:encore |vraiment )?de|n'ai (?:pas|aucun|aucune)|aucune?|jamais|ne (?:fais|propose|vends|partage|envoie) (?:pas|jamais|plus)|n'ai plus de)\b/);
// Un prix présenté comme une offre (« c'est 50€ pour… », « 5€ le selfie ») — pas « j'ai payé 3€ mon café ».
const PRODUCT_ANY = r(/\b(?:photos?|selfies?|clich[ée]s?|images?|aper[çc]us?|contenus?|vid[ée]os?|vocal|vocaux|audio|packs?|abonnement|acc[eè]s|lien|s[ée]ance|show)\b/);
const PRICE_AS_OFFER = { test: (x: string) => OFFER_CUE.test(x.replace(/[€$]/gu, " ")) || PRODUCT_ANY.test(x) || /(?:^|\s)(?:c'est|pour|à|a|seulement|juste|que)\s\d/u.test(x) };
const APPEL_VIDEO = /\bappels? vid[ée]os?\b/giu;

function sentences(t: string): string[] {
  return t.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Proposition inventée : un produit absent du catalogue actif présenté comme une offre, ou un prix qui ne correspond à aucune
 * offre réelle. `attached` : le média réellement joint à ce message (sa légende peut le nommer).
 */
export function inventedOffer(text: string, s: Sellable, attached: { photo?: boolean; video?: boolean } = {}): boolean {
  const kinds = new Set<ProductKind>(s.kinds);
  if (attached.photo) kinds.add("photo");
  if (attached.video) kinds.add("video");
  const all = sentences(norm(text).replace(APPEL_VIDEO, "appel"));
  const missingIn = (x: string) => KIND_NOUN.filter(([k, re]) => !kinds.has(k) && re.test(x)).map(([k]) => k);
  const anyMissing = all.some((x) => !NEGATION.test(x) && missingIn(x).length > 0);
  for (const x of all) {
    if (NEGATION.test(x)) continue;
    // Prix : seulement un prix réellement en vente, et jamais à côté d'un produit qui n'existe pas.
    const p = prices(x);
    if (p.length && (anyMissing || (p.some((v) => !s.prices.includes(v)) && PRICE_AS_OFFER.test(x)))) return true;
    // Pack, abonnement, contenu personnalisé : des produits par nature (aucun signal d'offre nécessaire).
    const missing = missingIn(x);
    if (missing.some((k) => k === "pack" || k === "subscription" || k === "custom")) return true;
    if (missing.length && OFFER_CUE.test(x)) return true;
  }
  return false;
}

// Préparation ou livraison annoncée comme engagée (« je te prépare ta vidéo », « c'est presque prêt », « ça arrive »).
// Vraie seulement si un média réel part avec ce message : le système ne prépare rien en coulisses.
const PREP_OBJ = String.raw`(?:ta |ton |tes |[çc]a\b|cette |quelque chose|l'envoi\b|le fichier\b|une surprise|un cadeau|(?:une |un |des |ma |mon )(?:petite? |nouvelle? |autre )?(?:vid[ée]os?|photos?|selfies?|vocal|audio|surprise|cadeau|contenus?|packs?|clips?))`;
const PREP_CLAIM = r(new RegExp(String.raw`\b(?:je (?:te |t')(?:pr[ée]pare|finalise|termine|tourne|monte|peaufine|r[ée]serve) ${PREP_OBJ}|(?:je suis|j'[ée]tais|je vais|juste) (?:en train de )?(?:te |t')?(?:pr[ée]parer|finaliser|terminer|tourner|monter|peaufiner) ${PREP_OBJ}|en (?:pleine )?pr[ée]paration\b|(?:en train de|je vais|je vais te|je te) (?:choisir|chercher|trouver|choisis|cherche) (?:la (?:meilleure|plus belle|photo|vid[ée]o)|une (?:photo|vid[ée]o)|ta |ton |quelque chose)|en train de (?:prendre|faire|tourner) (?:ma|une|ta|la) (?:photo|vid[ée]o|selfie)|[çc]a (?:arrive|va arriver) (?:tr[eè]s )?(?:vite|bient[ôo]t|tout de suite)|c'est (?:presque|bient[ôo]t|quasiment) pr[êe]t|(?:ta |ton |tes )(?:vid[ée]o|photo|surprise|cadeau|contenu|vocal)s? (?:arrive|est presque pr[êe]te?|sera pr[êe]te?)|tu (?:auras|vas (?:avoir|recevoir)|recevras) (?:ta|ton|tes) (?:vid[ée]o|photo|surprise|cadeau|contenu|selfie|pack|vocal|commande)s?|je reviens (?:tr[eè]s |vite |dans (?:un|une) (?:instant|minute) )?avec (?:ta|ton|tes|une|un))\b`, ""));
const ARRIVE_END = /(?:^|[\s,.…])[çc]a arrive[\s!.…💕🔥😘😏🤭😉❤️]*$/iu;
export function preparationClaim(text: string): boolean {
  return sentences(norm(text)).some((x) => PREP_CLAIM.test(x) || ARRIVE_END.test(x));
}
