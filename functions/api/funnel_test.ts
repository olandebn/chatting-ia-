// deno test functions/api/funnel_test.ts — parcours commercial : tous les contacts, compteurs par période, pagination, filtres.
import { assert, assertEquals } from "jsr:@std/assert@1";
import { contactFunnel, type FunnelChat, pageFunnel, parseFunnelQuery, type UsageAgg } from "./funnel.ts";

const L = { maxCalls: 15, interestFactor: 2, engagedFactor: 3 };
const chat = (id: number, over: Partial<FunnelChat> = {}): FunnelChat => ({ id, title: `Contact ${id}`, contact_status: "ACTIVE", ai_suspended: false, ai_suspended_source: null, ...over });
const use = (chat_id: number, all: number, reset = all, usdAll = all * 0.0006, usdReset = reset * 0.0006): UsageAgg =>
  ({ chat_id, calls_all: all, usd_all: usdAll, unpriced_all: 0, calls_reset: reset, usd_reset: usdReset, unpriced_reset: 0, last_call_at: `2026-12-07T10:${String(chat_id % 60).padStart(2, "0")}:00Z` });
const base = { previewChatIds: [] as number[], offeredChatIds: [] as number[], engagedChatIds: [] as number[], orderStartedChatIds: [] as number[], buyerChatIds: [] as number[], limits: L };

Deno.test("compteurs : historique, depuis réactivation et budget actuel distincts, sans remise à zéro", () => {
  const [old, reactivated] = contactFunnel({ ...base,
    chats: [chat(1, { contact_status: "OFFER_SENT" }), chat(2, { ai_budget_reset_at: "2026-12-07T12:00:00Z" })],
    usage: [use(1, 473), use(2, 40, 6)] });
  // Jamais réactivé : le budget actuel compte tout l'historique (473 > 30 : dépassement hérité, signalé).
  assertEquals([old.level, old.calls_all, old.calls_reset, old.budget_limit, old.budget_remaining, old.over_limit, old.reactivated_at], [2, 473, 473, 30, 0, 443, null]);
  // Réactivé : 40 appels historiques, 6 comptés pour le budget actuel, 9 restants.
  assertEquals([reactivated.calls_all, reactivated.calls_reset, reactivated.budget_limit, reactivated.budget_remaining, reactivated.over_limit], [40, 6, 15, 9, 0]);
  assertEquals([reactivated.usd_all, reactivated.usd_reset], [0.024, 0.0036]);
});

Deno.test("coût sans tarif : jamais présenté comme complet", () => {
  const [r] = contactFunnel({ ...base, chats: [chat(1)], usage: [{ ...use(1, 5), unpriced_all: 1, unpriced_reset: 0 }] });
  assertEquals([r.usd_all, r.usd_reset], [null, 0.003]);
});

Deno.test("niveaux : achat engagé valable → 45 ; refus après clic → commande « commencée » mais niveau 2 ; acheteur jamais rétrogradé ; « ne plus contacter » jamais engagé", () => {
  const rows = contactFunnel({ ...base,
    chats: [chat(1), chat(2, { contact_status: "OFFER_DECLINED" }), chat(3, { contact_status: "OFFER_DECLINED" }), chat(4, { do_not_contact: true, contact_status: "DO_NOT_CONTACT" })],
    usage: [use(1, 20), use(2, 20), use(3, 200)],
    offeredChatIds: [1, 2, 3], engagedChatIds: [1, 4], orderStartedChatIds: [1, 2, 3], buyerChatIds: [3] });
  const by = new Map(rows.map((r) => [r.chat_id, r]));
  assertEquals([by.get(1)!.level, by.get(1)!.budget_limit, by.get(1)!.budget_remaining], [3, 45, 25]);
  assertEquals([by.get(2)!.level, by.get(2)!.budget_limit, by.get(2)!.order_started, by.get(2)!.engaged], [2, 30, true, false]);
  assertEquals([by.get(3)!.level, by.get(3)!.budget_limit, by.get(3)!.budget_remaining, by.get(3)!.over_limit], ["client", null, null, 0]);
  assertEquals([by.get(4)!.engaged, by.get(4)!.level], [false, 1]);
});

const many = (n: number) => contactFunnel({ ...base,
  chats: Array.from({ length: n }, (_, k) => chat(k + 1, { title: k === 6 ? "Élodie" : `Contact ${k + 1}`, ai_suspended: k % 10 === 0, ai_suspended_source: k % 20 === 0 ? "budget" : "auto_refusal" })),
  usage: Array.from({ length: n }, (_, k) => use(k + 1, (k * 7) % 50)),
  previewChatIds: [1, 2, 3], offeredChatIds: [2, 3], engagedChatIds: [3] });

Deno.test("pagination : les 111 contacts sont tous accessibles, une seule fois, dans un ordre stable", () => {
  const rows = many(111);
  const seen: number[] = [];
  for (let p = 1; p <= 5; p++) {
    const r = pageFunnel(rows, parseFunnelQuery({ page: p, page_size: 25 }));
    assertEquals([r.total, r.pages, r.page], [111, 5, p]);
    seen.push(...r.rows.map((x) => x.chat_id));
  }
  assertEquals(seen.length, 111);
  assertEquals(new Set(seen).size, 111);
  // Même requête deux fois : même page (égalités départagées par identifiant).
  assertEquals(pageFunnel(rows, parseFunnelQuery({ page: 2 })).rows.map((x) => x.chat_id), pageFunnel(rows, parseFunnelQuery({ page: 2 })).rows.map((x) => x.chat_id));
  // Page hors limites : dernière page, jamais vide par erreur.
  assertEquals(pageFunnel(rows, parseFunnelQuery({ page: 99, page_size: 25 })).page, 5);
});

Deno.test("paramètres bornés : 1 à 100 lignes, page ≥ 1, recherche ≤ 80 caractères, valeurs inconnues ignorées", () => {
  const q = parseFunnelQuery({ page: -4, page_size: 100000, search: "x".repeat(500), level: "9", sort: "drop table", suspended: "??" });
  assertEquals([q.page, q.pageSize, q.search.length, q.level, q.sort, q.suspended], [1, 100, 80, null, "calls", null]);
  assertEquals(parseFunnelQuery({ level: "client" }).level, "client");
  assertEquals(parseFunnelQuery({ level: "3" }).level, 3);
});

Deno.test("recherche et filtres : niveau, preview, offre, achat engagé, suspension ; compteurs sur tous les contacts", () => {
  const rows = many(111);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ search: "elodie" })).rows.map((x) => x.title), ["Élodie"]); // sans accents
  assertEquals(pageFunnel(rows, parseFunnelQuery({ search: "42" })).rows.map((x) => x.chat_id), [42]);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ preview: "true" })).total, 3);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ offered: "true", preview: "true" })).total, 2);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ engaged: "true" })).rows.map((x) => x.chat_id), [3]);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ level: 3 })).total, 1);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ suspended: "any" })).total, 12);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ suspended: "budget" })).total, 6);
  assertEquals(pageFunnel(rows, parseFunnelQuery({ suspended: "none" })).total, 99);
  const r = pageFunnel(rows, parseFunnelQuery({ level: 3 }));
  assertEquals([r.counts.all, r.counts.preview, r.counts.engaged, r.counts.suspended], [111, 3, 1, 12]);
  assert(r.counts.level[1] + r.counts.level[2] + r.counts.level[3] + r.counts.level.client === 111);
});
