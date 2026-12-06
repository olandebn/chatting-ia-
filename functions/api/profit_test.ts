// deno test functions/api/profit_test.ts
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1";
import { profitSummary, validateProfitSettings } from "./profit.ts";

Deno.test("réglages : validation stricte, simulation par défaut possible, activation sans limite refusée", () => {
  const ok = validateProfitSettings({ contact_budget_mode: "simulate", contact_max_calls: "15", contact_max_usd: "0,03", contact_interest_factor: 2, soft_offer_enabled: true, soft_offer_after_messages: 6 });
  assertEquals([ok.contact_max_calls, ok.contact_max_usd, ok.soft_offer_after_messages], [15, 0.03, 6]);
  assertThrows(() => validateProfitSettings({ ...ok, contact_budget_mode: "maybe" }));
  assertThrows(() => validateProfitSettings({ ...ok, contact_max_calls: 2.5 }));
  assertThrows(() => validateProfitSettings({ ...ok, contact_interest_factor: 0.5 }));
  assertThrows(() => validateProfitSettings({ ...ok, soft_offer_after_messages: 1 }));
  assertThrows(() => validateProfitSettings({ ...ok, contact_budget_mode: "on", contact_max_calls: null, contact_max_usd: null }));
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
