// Règles du formulaire « Envoyer une offre Stars ⭐ » (tableau de bord), sans DOM ni réseau. Données anonymes.
// deno test functions/api/stars_manual_ui_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
// @ts-ignore module JavaScript du tableau de bord (sans types)
import { manualOfferBlocked, manualOfferDraft, newRequestId, orderTimeline, sellablePacks, sellablePhotos } from "../../pages/stars_manual_logic.js";

const NOW = Date.parse("2026-12-08T12:00:00Z");
const ITEMS = [
  { id: 7, tier: "paid", kind: "photo", active: true }, { id: 8, tier: "paid", kind: "photo", active: true },
  { id: 9, tier: "paid", kind: "photo", active: true }, { id: 10, tier: "paid", kind: "photo", active: true },
  { id: 20, tier: "free", kind: "photo", active: true }, { id: 21, tier: "paid", kind: "photo", active: false },
];
const OFFERS = [
  { id: 6, title: "Pack Découverte", star_count: 90, active: true, archived: false, adult_only: false, required_media: 3, star_offer_media: [{ media_id: 10, position: 2 }, { media_id: 8, position: 0 }, { media_id: 9, position: 1 }] },
  { id: 3, title: "Pack VIP", star_count: 290, active: true, archived: false, adult_only: false, required_media: 12, star_offer_media: [] },
  { id: 4, title: "Pack Premium", star_count: 190, active: false, archived: false, adult_only: false, required_media: 7, star_offer_media: [] },
];

Deno.test("formulaire : photos payantes actives seulement, packs actifs et complets", () => {
  assertEquals(sellablePhotos(ITEMS).map((m: any) => m.id), [7, 8, 9, 10]);
  const packs = sellablePacks(OFFERS, ITEMS);
  assertEquals(packs.map((p: any) => [p.id, p.complete]), [[6, true], [3, false]]);
  assertEquals(packs[0].media_ids, [8, 9, 10]);
});

Deno.test("formulaire : prix du pack par défaut, prix personnalisé signalé, erreurs claires", () => {
  const packs = sellablePacks(OFFERS, ITEMS);
  const d = manualOfferDraft({ mode: "pack", packId: 6, price: "", mediaIds: [] }, packs);
  assertEquals([d.ok, d.price, d.custom, d.count], [true, 90, false, 3]);
  assertEquals(d.body, { offer_id: 6, media_ids: [], star_count: 90, title: null, description: null });
  assertEquals(manualOfferDraft({ mode: "pack", packId: 6, price: "60", mediaIds: [] }, packs).custom, true);
  assertEquals(manualOfferDraft({ mode: "pack", packId: 3, price: "", mediaIds: [] }, packs).error, "Pack incomplet : il ne peut pas être vendu");
  assertEquals(manualOfferDraft({ mode: "photo", mediaIds: [], price: "35" }, packs).error, "Choisis au moins une photo");
  assertEquals(manualOfferDraft({ mode: "photo", mediaIds: [7], price: "" }, packs).error, "Prix : nombre entier entre 1 et 10000 Stars");
  assertEquals(manualOfferDraft({ mode: "photo", mediaIds: [7], price: "12.5" }, packs).ok, false);
  const one = manualOfferDraft({ mode: "photo", mediaIds: [7], price: "35" }, packs);
  assertEquals([one.ok, one.title, one.body.media_ids], [true, "Photo exclusive", [7]]);
});

Deno.test("bouton : indisponible pour les contacts non éligibles ou hors fenêtre de 24 h", () => {
  const S = { stars_enabled: true };
  const c = { id: 1, tg_chat_id: 99, last_contact_at: new Date(NOW - 3600e3).toISOString() };
  assertEquals(manualOfferBlocked(c, S, NOW), null);
  assert(manualOfferBlocked({ ...c, do_not_contact: true }, S, NOW));
  assert(manualOfferBlocked({ ...c, commercial_optout: true }, S, NOW));
  assert(manualOfferBlocked({ ...c, ai_suspended: true, ai_suspended_source: "not_paid" }, S, NOW));
  assert(manualOfferBlocked({ ...c, last_contact_at: new Date(NOW - 25 * 3600e3).toISOString() }, S, NOW)?.includes("24 h"));
  assert(manualOfferBlocked(c, { stars_enabled: false }, NOW)?.startsWith("Vente Stars fermée"));
  assertEquals(manualOfferBlocked(c, { stars_enabled: false, stars_test_tg_user_id: 99 }, NOW), null);
});

Deno.test("anti double envoi : identifiant de demande stable et valide ; historique lisible", () => {
  const id = newRequestId(() => new Uint8Array(12).fill(171));
  assertEquals(id, "m_" + "ab".repeat(12));
  assert(/^[A-Za-z0-9_-]{8,64}$/.test(newRequestId()));
  assertEquals(orderTimeline({ status: "offered", created_at: "t0" }).map((s: any) => s.label), ["Offre envoyée", "Paiement en attente"]);
  assertEquals(orderTimeline({ status: "delivered", created_at: "t0", paid_at: "t1", delivered_at: "t2" }).map((s: any) => s.label), ["Offre envoyée", "Paiement confirmé par Telegram", "Livraison effectuée"]);
  assertEquals(orderTimeline({ status: "delivery_failed", created_at: "t0", paid_at: "t1" }).at(-1)?.label, "Échec de livraison");
  assertEquals(orderTimeline({ status: "refunded", created_at: "t0", paid_at: "t1", refunded_at: "t3" }).at(-1)?.label, "Remboursée");
});

Deno.test("aperçu Telegram : la légende montrée dans le tableau de bord est exactement celle envoyée ; détail détruit", async () => {
  const { offerCaptionText, previewLayout } = await import("../../pages/stars_manual_logic.js");
  const { offerCaption } = await import("../worker/stars.ts");
  for (const [n, p] of [[1, 35], [3, 90], [10, 500]]) {
    const media = Array.from({ length: n }, (_, i) => ({ id: i + 1, ref: "x", kind: "photo" as const }));
    assertEquals(offerCaptionText(n, p), offerCaption({ star_count: p, media }));
  }
  for (const n of [1, 2, 3, 4, 7]) {
    const L = previewLayout(n, 0.75);
    assert(Math.max(L.W, L.H) <= 640 && Math.min(L.W, L.H) >= 64, "dimensions acceptées par le serveur");
    assert(L.cell <= 16, "chaque photo est réduite à 16 pixels de large au plus avant agrandissement");
    assertEquals(L.tiles.length, Math.min(n, 4));
  }
});
