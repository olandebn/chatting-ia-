// Provenance et conversion des offres Stars. Rien n'est deviné : un contact sans lien attribué est « inconnu ».
// Lecture seule : calcul pur à partir des lignes chargées par l'API.

export const SOURCES = ["instagram", "tiktok", "threads", "x", "other"] as const;
export const PLACEMENTS = ["bio", "story", "post", "reel", "dm", "other"] as const;

export type LinkRow = { id: number; label: string; source: string; placement: string; active: boolean };
export type ClickRow = { link_id: number };
export type ChatRow = { id: number; acquisition_link_id: number | null };
export type OrderRow = { chat_id: number; source: "auto" | "manual" | null; status: string; star_count: number; paid_at: string | null };

type Bucket = { contacts: number; offered: number; paid: number; stars: number };
const empty = (): Bucket => ({ contacts: 0, offered: 0, paid: 0, stars: 0 });
const rate = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null); // % à 0,1 près ; null si rien à diviser

export function acquisitionSummary(p: { links: LinkRow[]; clicks: ClickRow[]; chats: ChatRow[]; orders: OrderRow[] }) {
  const byLink = new Map<number, Bucket & { clicks: number }>();
  for (const l of p.links) byLink.set(l.id, { ...empty(), clicks: 0 });
  for (const c of p.clicks) { const b = byLink.get(Number(c.link_id)); if (b) b.clicks++; }
  const linkOf = new Map<number, number | null>();
  const unknown = empty();
  for (const c of p.chats) {
    const lid = c.acquisition_link_id != null && byLink.has(Number(c.acquisition_link_id)) ? Number(c.acquisition_link_id) : null;
    linkOf.set(Number(c.id), lid);
    (lid ? byLink.get(lid)! : unknown).contacts++;
  }
  // Par contact : a reçu une offre, a payé, Stars payées (une commande payée compte une fois).
  const perChat = new Map<number, { offered: boolean; paid: boolean; stars: number }>();
  const offers = { auto: { presented: 0, paid: 0, stars: 0 }, manual: { presented: 0, paid: 0, stars: 0 } };
  for (const o of p.orders) {
    const src = o.source === "manual" ? "manual" : "auto";
    offers[src].presented++;
    const isPaid = !!o.paid_at && ["paid", "delivered", "delivery_failed"].includes(o.status);
    if (isPaid) { offers[src].paid++; offers[src].stars += Number(o.star_count) || 0; }
    const pc = perChat.get(Number(o.chat_id)) ?? { offered: false, paid: false, stars: 0 };
    pc.offered = true;
    if (isPaid) { pc.paid = true; pc.stars += Number(o.star_count) || 0; }
    perChat.set(Number(o.chat_id), pc);
  }
  for (const [chatId, pc] of perChat) {
    const lid = linkOf.get(chatId) ?? null;
    const b = lid ? byLink.get(lid)! : unknown;
    if (pc.offered) b.offered++;
    if (pc.paid) b.paid++;
    b.stars += pc.stars;
  }
  return {
    links: p.links.map((l) => {
      const b = byLink.get(l.id)!;
      return { id: l.id, label: l.label, source: l.source, placement: l.placement, active: l.active, ...b,
        contact_rate: rate(b.contacts, b.clicks), offer_rate: rate(b.offered, b.contacts), pay_rate: rate(b.paid, b.offered) };
    }),
    unknown: { ...unknown, offer_rate: rate(unknown.offered, unknown.contacts), pay_rate: rate(unknown.paid, unknown.offered) },
    offers: {
      auto: { ...offers.auto, pay_rate: rate(offers.auto.paid, offers.auto.presented) },
      manual: { ...offers.manual, pay_rate: rate(offers.manual.paid, offers.manual.presented) },
    },
    note: "Provenance attribuée uniquement par la phrase pré-remplie du lien suivi ; sinon « inconnue ». Aucun pays déduit.",
  };
}

export type LinkInput = { source: string; placement: string; label: string; username: string; prefill: string | null };
export function validateLinkInput(b: any): LinkInput | string {
  const source = String(b?.source ?? "");
  const placement = String(b?.placement ?? "other");
  const label = String(b?.label ?? "").trim();
  const username = String(b?.username ?? "").trim().replace(/^@/, "");
  const prefill = b?.prefill == null || String(b.prefill).trim() === "" ? null : String(b.prefill).trim();
  if (!(SOURCES as readonly string[]).includes(source)) return "Source inconnue";
  if (!(PLACEMENTS as readonly string[]).includes(placement)) return "Emplacement inconnu";
  if (!label || label.length > 80) return "Nom du lien requis (80 caractères au plus)";
  if (!/^[A-Za-z0-9_]{4,64}$/.test(username)) return "Nom d'utilisateur Telegram invalide";
  if (prefill !== null && (prefill.length < 6 || prefill.length > 64)) return "Phrase pré-remplie : 6 à 64 caractères";
  return { source, placement, label, username, prefill };
}

export function newCode(): string {
  const a = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const r = crypto.getRandomValues(new Uint8Array(14));
  return Array.from(r, (x) => a[x % a.length]).join("");
}
