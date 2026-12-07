// deno test functions/api/profit_test.ts
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { avoidableCalls, profitSummary, validateProfitSettings } from "./profit.ts";

Deno.test("réglages : validation stricte, simulation par défaut possible, activation sans limite refusée", () => {
  const ok = validateProfitSettings({ contact_budget_mode: "simulate", contact_max_calls: "15", contact_max_usd: "0,03", contact_interest_factor: 2, soft_offer_enabled: true, soft_offer_after_messages: 6 });
  assertEquals([ok.contact_max_calls, ok.contact_max_usd, ok.soft_offer_after_messages], [15, 0.03, 6]);
  assertThrows(() => validateProfitSettings({ ...ok, contact_budget_mode: "maybe" }));
  assertThrows(() => validateProfitSettings({ ...ok, contact_max_calls: 2.5 }));
  assertThrows(() => validateProfitSettings({ ...ok, contact_interest_factor: 0.5 }));
  assertThrows(() => validateProfitSettings({ ...ok, soft_offer_after_messages: 1 }));
  assertThrows(() => validateProfitSettings({ ...ok, contact_budget_mode: "on", contact_max_calls: null, contact_max_usd: null, confirm_active: true }));
  // Mode actif : jamais sans confirmation explicite (formulaire pré-rempli, appel incomplet, valeur par défaut).
  assertThrows(() => validateProfitSettings({ ...ok, contact_budget_mode: "on" }, "simulate"), Error, "non confirmée");
  assertThrows(() => validateProfitSettings({ ...ok, contact_budget_mode: "on", confirm_active: "true" }, "simulate"), Error, "non confirmée");
  assertEquals(validateProfitSettings({ ...ok, contact_budget_mode: "on", confirm_active: true }, "simulate").contact_budget_mode, "on");
  assertEquals(validateProfitSettings({ ...ok, contact_budget_mode: "on" }, "on").contact_budget_mode, "on"); // déjà actif : simple mise à jour des seuils
  assertEquals(validateProfitSettings({ ...ok, contact_max_usd: "" }).contact_max_usd, null);
});

Deno.test("statistiques : seules les ventes confirmées comptent, aucune conversion Stars inventée", () => {
  const s = profitSummary({
    chats: [
      { id: 1, title: "A", contact_status: "CUSTOMER", ai_suspended: false, ai_suspended_source: null },
      { id: 2, title: "B", contact_status: "NOT_PAID", ai_suspended: true, ai_suspended_source: "auto_refusal" },
      { id: 3, title: "C", contact_status: "ACTIVE", ai_suspended: true, ai_suspended_source: "budget" },
      { id: 4, title: "D", contact_status: "OFFER_SENT", ai_suspended: false, ai_suspended_source: null },
    ],
    usage: [
      { chat_id: 1, estimated_usd: 0.001, error_category: null }, { chat_id: 3, estimated_usd: 0.004, error_category: null },
      { chat_id: 3, estimated_usd: 0.005, error_category: null }, { chat_id: null, estimated_usd: 0.001, error_category: null },
    ],
    offeredChatIds: [4], orders: [{ chat_id: 1, status: "paid", star_count: 250 }, { chat_id: 4, status: "offered", star_count: 100 }],
    payments: [{ chat_id: 1, amount: 9.99, currency: "usd" }],
    manualSales: [{ chat_id: 4, amount_cents: 1500 }],
    simulatedChatIds: [3, 3], softOfferChatIds: [4],
  });
  assertEquals(s.confirmed_sales, 2);          // commande Stars payée + paiement confirmé ; la commande « offered » n'est pas une vente
  assertEquals(s.buyers, 1);
  assertEquals(s.revenue_stars, 250);
  assertEquals(s.revenue_by_currency, { USD: 9.99 });
  assertEquals(s.unverified_manual_sales, 1);  // montrée à part, jamais additionnée
  assertEquals(s.ai_cost_usd, 0.011);
  assertEquals(s.cost_per_sale_usd, 0.0055);
  assertEquals(s.margin_usd, 9.98);
  assertEquals([s.contacts_offered, s.contacts_refused, s.contacts_suspended_budget, s.contacts_would_suspend], [2, 1, 1, 1]);
  assertEquals(s.contacts[0].chat_id, 3);       // le plus coûteux d'abord
  assertEquals(s.contacts[0].suspended, "budget");
  assert(s.unknown_costs.length > 0);
});

Deno.test("statistiques : sans tarif configuré, aucun coût inventé", () => {
  const s = profitSummary({ chats: [], usage: [{ chat_id: 1, estimated_usd: 0, error_category: "price_missing" }], offeredChatIds: [], orders: [], payments: [], manualSales: [], simulatedChatIds: [], softOfferChatIds: [] });
  assertEquals(s.ai_cost_usd, null);
  assertEquals(s.margin_usd, null);
  assertEquals(s.cost_per_sale_usd, null);
});

Deno.test("statistiques : devises séparées, jamais converties ; commandes non payées ou remboursées exclues ; marge seulement en $", () => {
  const s = profitSummary({
    chats: [{ id: 1, title: "A", contact_status: "CUSTOMER", ai_suspended: false, ai_suspended_source: null }],
    usage: [{ chat_id: 1, estimated_usd: 0.002, error_category: null }],
    offeredChatIds: [],
    orders: [
      { chat_id: 1, status: "paid", star_count: 100 }, { chat_id: 1, status: "refunded", star_count: 500 },
      { chat_id: 1, status: "offered", star_count: 50 }, { chat_id: 1, status: "cancelled", star_count: 50 },
    ],
    payments: [
      { chat_id: 1, amount: 10, currency: "eur" }, { chat_id: 1, amount: 5, currency: "EUR" },
      { chat_id: 1, amount: 3, currency: null },
    ],
    manualSales: [], simulatedChatIds: [], softOfferChatIds: [],
  });
  assertEquals(s.revenue_by_currency, { EUR: 15, "DEVISE INCONNUE": 3 });
  assertEquals(s.revenue_stars, 100);           // seule la commande payée
  assertEquals(s.confirmed_sales, 4);            // 1 commande Stars payée + 3 paiements confirmés
  assertEquals(s.margin_usd, null);              // aucun revenu en $ : aucune marge inventée (pas de conversion €→$)
});

Deno.test("économie estimée : appels après la limite, acheteurs jamais limités, limite élargie pour les intéressés", () => {
  assertEquals(avoidableCalls([0.001, 0.001, 0.001, 0.001], 2, null), { calls: 2, usd: 0.002 });
  assertEquals(avoidableCalls([0.02, 0.02, 0.02], null, 0.03), { calls: 1, usd: 0.02 }); // 0,04 dépensés ≥ 0,03 avant le 3e
  assertEquals(avoidableCalls([0.001, 0.001], 15, 0.03), { calls: 0, usd: 0 });
  const usage = (chat: number, n: number) => Array.from({ length: n }, () => ({ chat_id: chat, estimated_usd: 0.001, error_category: null }));
  const s = profitSummary({
    chats: [
      { id: 1, title: "Acheteur", contact_status: "CUSTOMER", ai_suspended: false, ai_suspended_source: null },
      { id: 2, title: "Neutre", contact_status: "ACTIVE", ai_suspended: false, ai_suspended_source: null },
      { id: 3, title: "Intéressé", contact_status: "INTERESTED", ai_suspended: false, ai_suspended_source: null },
      { id: 4, title: "Refus", contact_status: "NOT_PAID", ai_suspended: true, ai_suspended_source: "auto_refusal" },
      { id: 5, title: "Aide", contact_status: "ACTIVE", ai_suspended: false, ai_suspended_source: null, handoff_open: true },
    ],
    usage: [...usage(1, 40), ...usage(2, 20), ...usage(3, 35), ...usage(4, 3), ...usage(5, 2)],
    offeredChatIds: [], orders: [], payments: [{ chat_id: 1, amount: 5, currency: "eur" }], manualSales: [],
    simulatedChatIds: [], softOfferChatIds: [], limits: { maxCalls: 15, maxUsd: 0.03, interestFactor: 2 },
  });
  const by = (id: number) => s.contacts.find((c) => c.chat_id === id)!;
  assertEquals(by(1).avoidable_calls, 0);  // acheteur : aucune limite
  assertEquals(by(2).avoidable_calls, 5);  // 20 − 15
  assertEquals(by(3).avoidable_calls, 5);  // 35 − 30 (×2)
  assertEquals(s.savings_estimate!.calls, 10);
  assertEquals(s.savings_estimate!.contacts, 2);
  assertEquals(s.savings_estimate!.share_of_calls, 10);
  assertEquals(s.refusals.map((r) => r.chat_id), [4]);
  assertEquals(s.human_review.map((r) => [r.chat_id, r.reason]).sort(), [[3, "Intéressé, budget atteint"], [5, "Intervention demandée"]]);
  assertEquals(s.confirmed_sales, 1); // l'économie n'invente aucune vente
  // Sans seuils connus : pas d'estimation affichée.
  assertEquals(profitSummary({ chats: [], usage: [], offeredChatIds: [], orders: [], payments: [], manualSales: [], simulatedChatIds: [], softOfferChatIds: [] }).savings_estimate, null);
});

Deno.test("parcours par contact : niveau, preview, offre, commande, budget restant, motif de suspension", () => {
  const chat = (id: number, over: Record<string, unknown> = {}) => ({ id, title: `Contact ${id}`, contact_status: "ACTIVE", ai_suspended: false, ai_suspended_source: null, ...over });
  const calls = (chat_id: number, n: number, created_at = "2026-12-07T10:00:00Z") => Array.from({ length: n }, () => ({ chat_id, estimated_usd: 0.001, error_category: null, created_at }));
  const s = profitSummary({
    chats: [
      chat(1),
      chat(2, { contact_status: "INTERESTED" }),
      chat(3, { ai_suspended: true, ai_suspended_source: "budget", ai_suspended_reason: "Budget IA par contact atteint : 45 appels IA sans achat (limite 45, achat engagé)" }),
      chat(4, { contact_status: "CUSTOMER" }),
      chat(5, { ai_budget_reset_at: "2026-12-07T12:00:00Z" }),
    ],
    usage: [...calls(1, 5), ...calls(2, 12), ...calls(3, 45), ...calls(4, 60), ...calls(5, 14), ...calls(5, 2, "2026-12-07T13:00:00Z")],
    offeredChatIds: [2, 3], orders: [{ chat_id: 4, status: "paid", star_count: 100 }], payments: [], manualSales: [], simulatedChatIds: [], softOfferChatIds: [],
    limits: { maxCalls: 15, maxUsd: 0.03, interestFactor: 2, engagedFactor: 3 },
    previewChatIds: [2, 3], engagedChatIds: [3], orderStartedChatIds: [3],
  });
  const by = new Map(s.contacts.map((c) => [c.chat_id, c]));
  assertEquals([by.get(1)!.level, by.get(1)!.budget_limit, by.get(1)!.budget_remaining, by.get(1)!.preview_sent], [1, 15, 10, false]);
  assertEquals([by.get(2)!.level, by.get(2)!.budget_limit, by.get(2)!.budget_remaining, by.get(2)!.offered, by.get(2)!.preview_sent], [2, 30, 18, true, true]);
  const c3 = by.get(3)!;
  assertEquals([c3.level, c3.budget_limit, c3.budget_remaining, c3.order_started, c3.buyer, c3.suspended], [3, 45, 0, true, false, "budget"]);
  assert(String(c3.suspension_reason).includes("achat engagé"));
  assertEquals([by.get(4)!.level, by.get(4)!.budget_limit, by.get(4)!.buyer], ["client", null, true]);
  // Budget compté depuis la dernière réactivation : 2 appels après, pas 16.
  assertEquals([by.get(5)!.calls, by.get(5)!.budget_calls, by.get(5)!.budget_remaining], [16, 2, 13]);
});

Deno.test("parcours : commande commencée puis refusée → niveau 2 ou 1, jamais 3 ; la commande reste affichée « Commencée »", () => {
  const s = profitSummary({
    chats: [{ id: 9, title: "Contact 9", contact_status: "OFFER_DECLINED", ai_suspended: false, ai_suspended_source: null }],
    usage: [], offeredChatIds: [9], orders: [], payments: [], manualSales: [], simulatedChatIds: [], softOfferChatIds: [],
    limits: { maxCalls: 15, maxUsd: 0.03, interestFactor: 2, engagedFactor: 3 },
    engagedChatIds: [], orderStartedChatIds: [9],
  });
  const c = s.contacts[0];
  assertEquals([c.level, c.budget_limit, c.order_started, c.engaged], [2, 30, true, false]);
});
