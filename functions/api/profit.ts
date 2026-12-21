// Relais IA V6 — réglages de rentabilité (administrateur) et statistiques de rentabilité (logique pure, testable).
// Aucun chiffre inventé : seules les ventes confirmées (paiements « confirmed », commandes Stars payées) sont des ventes ;
// les ventes saisies à la main sont montrées à part (« non vérifiées ») ; une conversion Stars → $ n'est jamais supposée.

export const PROFIT_COLUMNS = "contact_budget_mode,contact_max_calls,contact_max_usd,contact_interest_factor,soft_offer_enabled,soft_offer_after_messages,proactive_offer,updated_at";

export type ProfitSettingsRow = {
  contact_budget_mode: "off" | "simulate" | "on";
  contact_max_calls: number | null;
  contact_max_usd: number | null;
  contact_interest_factor: number;
  soft_offer_enabled: boolean;
  soft_offer_after_messages: number;
  proactive_offer: boolean;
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
  if (b.proactive_offer !== undefined && typeof b.proactive_offer !== "boolean") throw new Error("Offre proposée d'elle-même : vrai/faux attendu");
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
    proactive_offer: b.proactive_offer === true,
  };
}

// ---------- Statistiques ----------
export type ProfitInput = {
  chats: { id: number; title: string | null; contact_status: string | null; ai_suspended: boolean; ai_suspended_source: string | null; do_not_contact?: boolean; handoff_open?: boolean; ai_suspended_reason?: string | null; ai_budget_reset_at?: string | null }[];
  usage: { chat_id: number | null; estimated_usd: number | null; error_category: string | null; created_at?: string | null }[];
  offeredChatIds: number[];                 // offres présentées (funnel_events offer_presented / stars_offer_presented)
  orders: { chat_id: number; status: string; star_count: number }[];
  payments: { chat_id: number | null; amount: number | null; currency: string | null }[]; // statut « confirmed » uniquement
  manualSales: { chat_id: number | null; amount_cents: number | null }[];               // saisies à la main, non vérifiées
  simulatedChatIds: number[];               // contacts que le mode simulation aurait suspendus
  softOfferChatIds: number[];               // contacts à qui l'évocation unique a été faite
  /** Seuils à évaluer (réglages enregistrés) : estimation des appels qu'ils auraient évités sur la période. */
  limits?: { maxCalls: number | null; maxUsd: number | null; interestFactor: number; engagedFactor?: number };
  previewChatIds?: number[];                // preview gratuite réellement envoyée (confirmée par Telegram)
  engagedChatIds?: number[];                // achat engagé encore valable (aucun refus depuis) : clic, demande d'achat explicite, paiement commencé
  orderStartedChatIds?: number[];           // commande commencée : clic sur un lien de paiement ou paiement Stars commencé
};

/** Niveau commercial d'un contact (même règle que le moteur) : 1 ordinaire, 2 intérêt réel, 3 achat engagé ; « client » sans limite. */
export function contactLevel(c: { buyer: boolean; engaged: boolean; interested: boolean }): 1 | 2 | 3 | "client" {
  return c.buyer ? "client" : c.engaged ? 3 : c.interested ? 2 : 1;
}

/**
 * Appels IA qu'un budget par contact aurait évités sur la période (estimation, jamais une économie réalisée) :
 * pour chaque contact sans achat, dès que ses appels ou son coût atteignent la limite (élargie s'il a montré un intérêt),
 * les appels suivants n'auraient pas eu lieu. Même règle que le moteur (budgetDecision), appliquée appel par appel.
 */
export function avoidableCalls(seq: number[], limitCalls: number | null, limitUsd: number | null): { calls: number; usd: number } {
  let spent = 0;
  for (let i = 0; i < seq.length; i++) {
    if ((limitCalls !== null && i >= limitCalls) || (limitUsd !== null && spent >= limitUsd)) {
      const rest = seq.slice(i);
      return { calls: rest.length, usd: rest.reduce((t, x) => t + x, 0) };
    }
    spent += seq[i];
  }
  return { calls: 0, usd: 0 };
}

const PAID = ["paid", "delivered", "delivery_failed"];
const LEVEL_FACTOR = (L: NonNullable<ProfitInput["limits"]>, level: 1 | 2 | 3) =>
  level === 3 ? Math.max(L.engagedFactor ?? 3, L.interestFactor) : level === 2 ? L.interestFactor : 1;
const INTEREST = ["INTERESTED", "OFFER_SENT", "CUSTOMER"];
const REFUSAL = ["NOT_PAID", "OFFER_DECLINED", "COMMERCIAL_OPTOUT"];
const r6 = (x: number) => Math.round(x * 1e6) / 1e6;

export function profitSummary(i: ProfitInput) {
  const per = new Map<number, { calls: number; usd: number; unpriced: number; seq: number[] }>();
  // Appels comptés pour le budget : depuis la dernière réactivation (comme le moteur), dans la période lue.
  const resetAt = new Map(i.chats.map((c) => [c.id, c.ai_budget_reset_at ?? null]));
  const budgetCalls = new Map<number, number>();
  let totalUsd = 0, unpriced = 0, calls = 0;
  for (const u of i.usage) {
    calls++;
    const isPriced = u.error_category !== "price_missing";
    if (isPriced) totalUsd += Number(u.estimated_usd ?? 0); else unpriced++;
    if (u.chat_id === null) continue;
    const p = per.get(u.chat_id) ?? { calls: 0, usd: 0, unpriced: 0, seq: [] };
    p.calls++; if (isPriced) p.usd += Number(u.estimated_usd ?? 0); else p.unpriced++;
    p.seq.push(isPriced ? Number(u.estimated_usd ?? 0) : 0);
    per.set(u.chat_id, p);
    const r = resetAt.get(u.chat_id);
    if (!r || !u.created_at || u.created_at > r) budgetCalls.set(u.chat_id, (budgetCalls.get(u.chat_id) ?? 0) + 1);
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
  const simulated = new Set(i.simulatedChatIds);
  const previewed = new Set(i.previewChatIds ?? []);
  const engagedSet = new Set(i.engagedChatIds ?? []);
  const started = new Set(i.orderStartedChatIds ?? []);
  const L = i.limits ?? null;
  let avoidCalls = 0, avoidUsd = 0, avoidContacts = 0;
  const contacts = i.chats.map((c) => {
    const p = per.get(c.id) ?? { calls: 0, usd: 0, unpriced: 0, seq: [] as number[] };
    const status = c.contact_status ?? "ACTIVE";
    const buyer = buyers.has(c.id);
    const interested = INTEREST.includes(status) || offered.has(c.id);
    // Une commande commencée puis refusée ne vaut plus achat engagé : seule la liste « encore valable » compte.
    const engaged = engagedSet.has(c.id);
    const level = contactLevel({ buyer, engaged, interested });
    // Un acheteur n'a jamais de limite ; un contact intéressé (niveau 2) ou engagé (niveau 3) a la limite élargie.
    const k = L ? LEVEL_FACTOR(L, level === "client" ? 1 : level) : 1;
    const limit = L && L.maxCalls !== null && L.maxCalls > 0 && !buyer ? Math.round(L.maxCalls * k) : null;
    const used = budgetCalls.get(c.id) ?? 0;
    const av = !L || buyer ? { calls: 0, usd: 0 } : avoidableCalls(p.seq,
      L.maxCalls === null || L.maxCalls <= 0 ? null : Math.round(L.maxCalls * k),
      L.maxUsd === null || L.maxUsd <= 0 ? null : L.maxUsd * k);
    if (av.calls) { avoidCalls += av.calls; avoidUsd += av.usd; avoidContacts++; }
    const suspended = c.ai_suspended ? (c.ai_suspended_source === "budget" ? "budget" : c.ai_suspended_source === "owner" ? "owner" : "refusal") : null;
    // Reprise humaine : demande d'intervention ouverte, ou contact intéressé que le budget arrête (ou arrêterait).
    const review = c.handoff_open ? "Intervention demandée"
      : buyer && suspended === "budget" ? "Acheteur suspendu pour budget"
      : interested && !buyer && (suspended === "budget" || simulated.has(c.id) || av.calls > 0) ? "Intéressé, budget atteint"
      : null;
    return {
      chat_id: c.id, title: c.title, status, calls: p.calls, usd: p.unpriced ? null : r6(p.usd),
      suspended, offered: offered.has(c.id), buyer, refused: REFUSAL.includes(status), would_suspend: simulated.has(c.id),
      avoidable_calls: av.calls, avoidable_usd: r6(av.usd), review,
      level, interest: interested || engaged, engaged, preview_sent: previewed.has(c.id), order_started: started.has(c.id),
      budget_calls: used, budget_limit: limit, budget_remaining: limit === null ? null : Math.max(0, limit - used),
      suspension_reason: c.ai_suspended ? (c.ai_suspended_reason ?? null) : null,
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
    // Estimation à seuils constants sur la période : appels qui n'auraient pas eu lieu (aucune vente n'est supposée).
    savings_estimate: L ? { calls: avoidCalls, usd: r6(avoidUsd), contacts: avoidContacts, share_of_calls: calls ? Math.round((avoidCalls / calls) * 1000) / 10 : 0, limits: L } : null,
    refusals: contacts.filter((c) => c.refused).slice(0, 50).map((c) => ({ chat_id: c.chat_id, title: c.title, status: c.status, calls: c.calls, usd: c.usd })),
    human_review: contacts.filter((c) => c.review).slice(0, 30).map((c) => ({ chat_id: c.chat_id, title: c.title, status: c.status, reason: c.review, calls: c.calls, usd: c.usd })),
  };
}
