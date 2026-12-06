// Relais IA V6 — réglages de rentabilité (administrateur) et statistiques de rentabilité (logique pure, testable).
// Aucun chiffre inventé : seules les ventes confirmées (paiements « confirmed », commandes Stars payées) sont des ventes ;
// les ventes saisies à la main sont montrées à part (« non vérifiées ») ; une conversion Stars → $ n'est jamais supposée.

export const PROFIT_COLUMNS = "contact_budget_mode,contact_max_calls,contact_max_usd,contact_interest_factor,soft_offer_enabled,soft_offer_after_messages,updated_at";

export type ProfitSettingsRow = {
  contact_budget_mode: "off" | "simulate" | "on";
  contact_max_calls: number | null;
  contact_max_usd: number | null;
  contact_interest_factor: number;
  soft_offer_enabled: boolean;
  soft_offer_after_messages: number;
};

function num(v: unknown, field: string, o: { int?: boolean; min: number; max: number; nullable?: boolean }): number | null {
  if (v === null || v === undefined || v === "") {
    if (o.nullable) return null;
    throw new Error(`${field} : valeur requise`);
  }
  const n = typeof v === "number" ? v : Number(String(v).replace(",", "."));
  if (!Number.isFinite(n)) throw new Error(`${field} : nombre attendu`);
  if (o.int && !Number.isInteger(n)) throw new Error(`${field} : nombre entier attendu`);
  if (n < o.min || n > o.max) throw new Error(`${field} : entre ${o.min} et ${o.max}`);
  return n;
}

/** current : mode enregistré. Passer en « on » exige une confirmation explicite (confirm_active === true) :
 *  ni un formulaire pré-rempli, ni un appel incomplet ne peuvent activer les suspensions automatiques par accident. */
export function validateProfitSettings(b: Record<string, unknown>, current: string | null = null): ProfitSettingsRow {
  const mode = b.contact_budget_mode;
  if (mode !== "off" && mode !== "simulate" && mode !== "on") throw new Error("Mode du budget par contact : off, simulate ou on");
  if (mode === "on" && current !== "on" && b.confirm_active !== true) throw new Error("Activation du mode actif non confirmée : rien n'a été modifié");
  if (typeof b.soft_offer_enabled !== "boolean") throw new Error("Évocation des offres : vrai/faux attendu");
  const maxCalls = num(b.contact_max_calls, "Appels IA max par contact", { int: true, min: 1, max: 10000, nullable: true });
  const maxUsd = num(b.contact_max_usd, "Budget IA max par contact ($)", { min: 0.0001, max: 100, nullable: true });
  if (mode === "on" && maxCalls === null && maxUsd === null) throw new Error("Pour activer le budget par contact, indique au moins une limite (appels ou $)");
  return {
    contact_budget_mode: mode,
    contact_max_calls: maxCalls,
    contact_max_usd: maxUsd === null ? null : Math.round(maxUsd * 1e4) / 1e4,
    contact_interest_factor: num(b.contact_interest_factor, "Multiplicateur si intérêt", { min: 1, max: 10 })!,
    soft_offer_enabled: b.soft_offer_enabled,
    soft_offer_after_messages: num(b.soft_offer_after_messages, "Messages avant la première évocation", { int: true, min: 2, max: 100 })!,
  };
}

// ---------- Statistiques ----------
export type ProfitInput = {
  chats: { id: number; title: string | null; contact_status: string | null; ai_suspended: boolean; ai_suspended_source: string | null; do_not_contact?: boolean }[];
  usage: { chat_id: number | null; estimated_usd: number | null; error_category: string | null }[];
  offeredChatIds: number[];                 // offres présentées (funnel_events offer_presented / stars_offer_presented)
  orders: { chat_id: number; status: string; star_count: number }[];
  payments: { chat_id: number | null; amount: number | null; currency: string | null }[]; // statut « confirmed » uniquement
  manualSales: { chat_id: number | null; amount_cents: number | null }[];               // saisies à la main, non vérifiées
  simulatedChatIds: number[];               // contacts que le mode simulation aurait suspendus
  softOfferChatIds: number[];               // contacts à qui l'évocation unique a été faite
};

const PAID = ["paid", "delivered", "delivery_failed"];
const INTEREST = ["INTERESTED", "OFFER_SENT", "CUSTOMER"];
const REFUSAL = ["NOT_PAID", "OFFER_DECLINED", "COMMERCIAL_OPTOUT"];
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export function profitSummary(i: ProfitInput) {
  const per = new Map<number, { calls: number; usd: number; unpriced: number }>();
  let totalUsd = 0, unpriced = 0, calls = 0;
  for (const u of i.usage) {
    calls++;
    const isPriced = u.error_category !== "price_missing";
    if (isPriced) totalUsd += Number(u.estimated_usd ?? 0); else unpriced++;
    if (u.chat_id === null) continue;
    const p = per.get(u.chat_id) ?? { calls: 0, usd: 0, unpriced: 0 };
    p.calls++; if (isPriced) p.usd += Number(u.estimated_usd ?? 0); else p.unpriced++;
    per.set(u.chat_id, p);
  }
  const paidOrders = i.orders.filter((o) => PAID.includes(o.status));
  const buyers = new Set<number>([...paidOrders.map((o) => o.chat_id), ...i.payments.filter((p) => p.chat_id !== null).map((p) => p.chat_id!)]);
  const offered = new Set<number>([...i.offeredChatIds, ...i.orders.map((o) => o.chat_id)]);
  const revenueByCurrency: Record<string, number> = {};
  for (const p of i.payments) {
    if (p.amount === null) continue;
    const c = p.currency && p.currency.trim() ? p.currency.trim().toUpperCase() : "DEVISE INCONNUE"; // jamais deviné, jamais converti
    revenueByCurrency[c] = Math.round(((revenueByCurrency[c] ?? 0) + Number(p.amount)) * 100) / 100;
  }
  const starsRevenue = paidOrders.reduce((t, o) => t + Number(o.star_count ?? 0), 0);
  const sales = paidOrders.length + i.payments.length;
  const withCost = [...per.values()].filter((p) => p.calls > 0);
  const contacts = i.chats.map((c) => {
    const p = per.get(c.id) ?? { calls: 0, usd: 0, unpriced: 0 };
    return {
      chat_id: c.id, title: c.title, status: c.contact_status ?? "ACTIVE", calls: p.calls, usd: p.unpriced ? null : r6(p.usd),
      suspended: c.ai_suspended ? (c.ai_suspended_source === "budget" ? "budget" : c.ai_suspended_source === "owner" ? "owner" : "refusal") : null,
      offered: offered.has(c.id), buyer: buyers.has(c.id),
    };
  }).sort((a, b) => (b.usd ?? 0) - (a.usd ?? 0) || b.calls - a.calls);
  // Marge : calculable seulement pour un chiffre d'affaires en dollars (le coût IA est en dollars) ; rien n'est converti.
  const usdRevenue = revenueByCurrency.USD ?? null;
  return {
    conversations: i.chats.length,
    ai_calls: calls,
    ai_cost_usd: unpriced === calls && calls > 0 ? null : r6(totalUsd),
    ai_unpriced_calls: unpriced,
    cost_per_contact_usd: withCost.length ? r6(totalUsd / withCost.length) : null,
    contacts_with_ai: withCost.length,
    contacts_offered: offered.size,
    contacts_interested: i.chats.filter((c) => INTEREST.includes(c.contact_status ?? "") || offered.has(c.id)).length,
    contacts_refused: i.chats.filter((c) => REFUSAL.includes(c.contact_status ?? "")).length,
    contacts_do_not_contact: i.chats.filter((c) => c.do_not_contact || c.contact_status === "DO_NOT_CONTACT").length,
    contacts_suspended_budget: i.chats.filter((c) => c.ai_suspended && c.ai_suspended_source === "budget").length,
    contacts_would_suspend: new Set(i.simulatedChatIds).size,
    contacts_soft_offer: new Set(i.softOfferChatIds).size,
    confirmed_sales: sales,
    buyers: buyers.size,
    revenue_by_currency: revenueByCurrency,
    revenue_stars: starsRevenue,
    unverified_manual_sales: i.manualSales.length,
    unverified_manual_cents: i.manualSales.reduce((t, s) => t + Number(s.amount_cents ?? 0), 0),
    cost_per_sale_usd: sales ? r6(totalUsd / sales) : null,
    margin_usd: usdRevenue === null ? null : Math.round((usdRevenue - totalUsd) * 100) / 100,
    // Frais connus et inconnus : la marge ci-dessus ne déduit que le coût IA mesuré.
    unknown_costs: ["Commission Telegram / Stars et taux de conversion Stars → $", "Frais des prestataires de paiement", "Hébergement Supabase et autres abonnements"],
    contacts: contacts.slice(0, 50),
  };
}
