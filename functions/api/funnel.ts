// Relais IA V6 — parcours commercial par contact (logique pure, testable) : tous les contacts, pagination, recherche, filtres.
// Les compteurs viennent de la base (contact_usage_by_chat) : rien n'est remis à zéro, rien n'est estimé.
//   * historique         : tous les appels IA réussis du contact ;
//   * depuis réactivation : appels après la dernière réactivation (= ce que le worker compte pour le budget actuel) ;
//   * plafond            : selon le niveau commercial (15 / 30 / 45 avec les réglages actuels ; client : sans limite).

export type UsageAgg = {
  chat_id: number; calls_all: number; usd_all: number | string | null; unpriced_all: number;
  calls_reset: number; usd_reset: number | string | null; unpriced_reset: number; last_call_at: string | null;
};
export type FunnelChat = {
  id: number; title: string | null; contact_status: string | null; ai_suspended: boolean; ai_suspended_source: string | null;
  ai_suspended_reason?: string | null; ai_budget_reset_at?: string | null; do_not_contact?: boolean; last_message_at?: string | null;
};
export type FunnelLimits = { maxCalls: number | null; interestFactor: number; engagedFactor: number };
export type FunnelInput = {
  chats: FunnelChat[];
  usage: UsageAgg[];
  previewChatIds: number[];      // preview gratuite réellement envoyée (confirmée par Telegram)
  offeredChatIds: number[];      // offre présentée (lien ou Stars)
  engagedChatIds: number[];      // achat engagé encore valable (aucun refus depuis)
  orderStartedChatIds: number[]; // clic sur un lien de paiement ou paiement Stars commencé (même abandonné ou refusé ensuite)
  buyerChatIds: number[];        // achat confirmé (paiement confirmé ou commande Stars payée)
  limits: FunnelLimits | null;
};
export type Level = 1 | 2 | 3 | "client";
export type FunnelRow = {
  chat_id: number; title: string | null; status: string; level: Level;
  interest: boolean; engaged: boolean; preview_sent: boolean; offered: boolean; order_started: boolean; buyer: boolean;
  suspended: "budget" | "owner" | "refusal" | null; suspension_reason: string | null;
  calls_all: number; usd_all: number | null;
  reactivated_at: string | null; calls_reset: number; usd_reset: number | null;
  budget_limit: number | null; budget_remaining: number | null;
  /** Appels comptés au-delà du plafond actuel : consommation antérieure à l'activation des plafonds ou à un changement de niveau.
   *  Le contact sera mis « À examiner » à son prochain message, sans appel IA. */
  over_limit: number;
  last_call_at: string | null;
};

const INTEREST = ["INTERESTED", "OFFER_SENT", "CUSTOMER"];
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;
const usd = (v: number | string | null | undefined, unpriced: number) => (unpriced > 0 ? null : r6(Number(v ?? 0)));

export function levelOf(c: { buyer: boolean; engaged: boolean; interested: boolean }): Level {
  return c.buyer ? "client" : c.engaged ? 3 : c.interested ? 2 : 1;
}
export function levelLimit(L: FunnelLimits | null, level: Level): number | null {
  if (!L || L.maxCalls === null || L.maxCalls <= 0 || level === "client") return null;
  const k = level === 3 ? Math.max(L.engagedFactor, L.interestFactor) : level === 2 ? L.interestFactor : 1;
  return Math.round(L.maxCalls * k);
}

export function contactFunnel(i: FunnelInput): FunnelRow[] {
  const use = new Map(i.usage.map((u) => [Number(u.chat_id), u]));
  const set = (a: number[]) => new Set(a.map(Number));
  const previews = set(i.previewChatIds), offered = set(i.offeredChatIds), engaged = set(i.engagedChatIds), started = set(i.orderStartedChatIds), buyers = set(i.buyerChatIds);
  return i.chats.map((c) => {
    const u = use.get(c.id);
    const status = c.contact_status ?? "ACTIVE";
    const buyer = buyers.has(c.id);
    const eng = engaged.has(c.id) && !c.do_not_contact;
    const interested = INTEREST.includes(status) || offered.has(c.id);
    const level = levelOf({ buyer, engaged: eng, interested });
    const limit = levelLimit(i.limits, level);
    const callsReset = u?.calls_reset ?? 0;
    return {
      chat_id: c.id, title: c.title, status, level,
      interest: interested || eng, engaged: eng, preview_sent: previews.has(c.id), offered: offered.has(c.id), order_started: started.has(c.id), buyer,
      suspended: c.ai_suspended ? (c.ai_suspended_source === "budget" ? "budget" : c.ai_suspended_source === "owner" ? "owner" : "refusal") : null,
      suspension_reason: c.ai_suspended ? (c.ai_suspended_reason ?? null) : null,
      calls_all: u?.calls_all ?? 0, usd_all: u ? usd(u.usd_all, u.unpriced_all) : 0,
      reactivated_at: c.ai_budget_reset_at ?? null, calls_reset: callsReset, usd_reset: u ? usd(u.usd_reset, u.unpriced_reset) : 0,
      budget_limit: limit, budget_remaining: limit === null ? null : Math.max(0, limit - callsReset),
      over_limit: limit === null ? 0 : Math.max(0, callsReset - limit),
      last_call_at: u?.last_call_at ?? null,
    };
  });
}

// ---------- Pagination, recherche, filtres ----------
export type FunnelQuery = {
  page: number; pageSize: number; search: string;
  level: Level | null; preview: boolean | null; offered: boolean | null; engaged: boolean | null;
  suspended: "any" | "none" | "budget" | "refusal" | "owner" | null;
  sort: "calls" | "remaining" | "recent" | "name";
};
const bool = (v: unknown) => (v === true || v === "true" || v === "yes" ? true : v === false || v === "false" || v === "no" ? false : null);

/** Paramètres reçus du navigateur : tout est borné (page ≥ 1, 1 à 100 lignes, recherche ≤ 80 caractères). */
export function parseFunnelQuery(b: Record<string, unknown>): FunnelQuery {
  const lv = b.level === "client" ? "client" : [1, 2, 3].includes(Number(b.level)) && b.level !== null && b.level !== "" ? (Number(b.level) as 1 | 2 | 3) : null;
  const sp = ["any", "none", "budget", "refusal", "owner"].includes(String(b.suspended)) ? (b.suspended as FunnelQuery["suspended"]) : null;
  const so = ["calls", "remaining", "recent", "name"].includes(String(b.sort)) ? (b.sort as FunnelQuery["sort"]) : "calls";
  return {
    page: Math.max(1, Math.floor(Number(b.page) || 1)),
    pageSize: Math.min(100, Math.max(1, Math.floor(Number(b.page_size) || 25))),
    search: String(b.search ?? "").trim().slice(0, 80),
    level: lv, preview: bool(b.preview), offered: bool(b.offered), engaged: bool(b.engaged), suspended: sp, sort: so,
  };
}

const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export function pageFunnel(rows: FunnelRow[], q: FunnelQuery) {
  const needle = fold(q.search);
  const filtered = rows.filter((r) =>
    (!needle || fold(r.title ?? "").includes(needle) || String(r.chat_id) === needle)
    && (q.level === null || r.level === q.level)
    && (q.preview === null || r.preview_sent === q.preview)
    && (q.offered === null || r.offered === q.offered)
    && (q.engaged === null || r.engaged === q.engaged)
    && (q.suspended === null || (q.suspended === "any" ? r.suspended !== null : q.suspended === "none" ? r.suspended === null : r.suspended === q.suspended)));
  const by: Record<FunnelQuery["sort"], (a: FunnelRow, b: FunnelRow) => number> = {
    calls: (a, b) => b.calls_all - a.calls_all,
    remaining: (a, b) => (a.budget_remaining ?? Infinity) - (b.budget_remaining ?? Infinity),
    recent: (a, b) => String(b.last_call_at ?? "").localeCompare(String(a.last_call_at ?? "")),
    name: (a, b) => String(a.title ?? "").localeCompare(String(b.title ?? ""), "fr"),
  };
  // Tri stable : à égalité, par identifiant (une même page renvoie toujours les mêmes contacts).
  filtered.sort((a, b) => by[q.sort](a, b) || a.chat_id - b.chat_id);
  const total = filtered.length;
  const pages = Math.max(1, Math.ceil(total / q.pageSize));
  const page = Math.min(q.page, pages);
  const count = (f: (r: FunnelRow) => boolean) => rows.filter(f).length;
  return {
    total, page, pages, page_size: q.pageSize,
    rows: filtered.slice((page - 1) * q.pageSize, page * q.pageSize),
    // Compteurs sur TOUS les contacts (avant filtres), pour les boutons de filtre.
    counts: {
      all: rows.length,
      level: { 1: count((r) => r.level === 1), 2: count((r) => r.level === 2), 3: count((r) => r.level === 3), client: count((r) => r.level === "client") },
      preview: count((r) => r.preview_sent), offered: count((r) => r.offered), engaged: count((r) => r.engaged),
      suspended: count((r) => r.suspended !== null), over_limit: count((r) => r.over_limit > 0),
    },
  };
}
