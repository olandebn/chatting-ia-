// Provenance Instagram → Telegram et conversion des offres Stars : rien n'est deviné, aucune donnée personnelle.
// deno test --allow-read functions/api/acquisition_test.ts
import { assert, assertEquals } from "jsr:@std/assert@1";
import { acquisitionSummary, newCode, validateLinkInput } from "./acquisition.ts";
import { matchAcquisition } from "../telegram-webhook/acquisition.ts";
import { safeTelegramTarget } from "../go/targets.ts";

const LINKS = [
  { id: 1, label: "Bio Instagram", source: "instagram", placement: "bio", active: true },
  { id: 2, label: "Story", source: "instagram", placement: "story", active: true },
];

Deno.test("attribution : seulement la phrase pré-remplie exacte d'un lien actif ; sinon inconnue", () => {
  const links = [{ id: 1, prefill: "Coucou Elyna, je viens de ta bio", active: true }, { id: 2, prefill: "Salut, vu ta story", active: true }];
  assertEquals(matchAcquisition("coucou elyna, je viens de ta bio 👋", links), 1);
  assertEquals(matchAcquisition("Salut,  vu ta STORY", links), 2);
  // Aucun indice indirect : prénom, langue, mention d'Instagram, pays → aucune attribution.
  for (const t of ["salut je t'ai vue sur insta", "Je suis sénégalais", "Bonjour", ""]) assertEquals(matchAcquisition(t, links), null, t);
  assertEquals(matchAcquisition("Coucou Elyna, je viens de ta bio", [{ id: 1, prefill: "Coucou Elyna, je viens de ta bio", active: false }]), null);
});

Deno.test("attribution ambiguë (deux phrases présentes) : aucune", () => {
  const links = [{ id: 1, prefill: "vu ta bio", active: true }, { id: 2, prefill: "vu ta story", active: true }];
  assertEquals(matchAcquisition("vu ta bio et vu ta story", links), null);
});

Deno.test("bilan : clics, contacts, offres, payeurs et Stars par lien ; le reste en « inconnue »", () => {
  const r = acquisitionSummary({
    links: LINKS,
    clicks: [{ link_id: 1 }, { link_id: 1 }, { link_id: 1 }, { link_id: 2 }],
    chats: [{ id: 10, acquisition_link_id: 1 }, { id: 11, acquisition_link_id: null }, { id: 12, acquisition_link_id: 1 }],
    orders: [
      { chat_id: 10, source: "auto", status: "delivered", star_count: 35, paid_at: "2026-12-09T08:38:00Z" },
      { chat_id: 12, source: "manual", status: "offered", star_count: 90, paid_at: null },
      { chat_id: 11, source: "manual", status: "delivered", star_count: 35, paid_at: "2026-12-08T01:04:00Z" },
      { chat_id: 99, source: "auto", status: "refunded", star_count: 35, paid_at: "2026-12-08T01:04:00Z" },
    ],
  });
  const bio = r.links.find((l) => l.id === 1)!;
  assertEquals([bio.clicks, bio.contacts, bio.offered, bio.paid, bio.stars], [3, 2, 2, 1, 35]);
  assertEquals(bio.contact_rate, 66.7);
  assertEquals(bio.pay_rate, 50);
  const story = r.links.find((l) => l.id === 2)!;
  assertEquals([story.clicks, story.contacts, story.offer_rate], [1, 0, null]); // pas de taux sans dénominateur
  assertEquals([r.unknown.contacts, r.unknown.offered, r.unknown.paid, r.unknown.stars], [1, 2, 1, 35]); // contact hors période → inconnu
  assertEquals([r.offers.auto.presented, r.offers.auto.paid, r.offers.manual.presented, r.offers.manual.paid], [2, 1, 2, 1]); // remboursé ≠ payé
  assert(r.note.includes("Aucun pays"));
});

Deno.test("création de lien : entrées validées, destination t.me uniquement, code aléatoire", () => {
  assertEquals(typeof validateLinkInput({ source: "instagram", placement: "bio", label: "Bio", username: "@elyna_test", prefill: "Coucou je viens d'Instagram" }), "object");
  assertEquals(validateLinkInput({ source: "facebook", placement: "bio", label: "x", username: "abcd", prefill: null }), "Source inconnue");
  assertEquals(validateLinkInput({ source: "instagram", placement: "bio", label: "x", username: "a b", prefill: null }), "Nom d'utilisateur Telegram invalide");
  assert(/^[A-Za-z0-9]{14}$/.test(newCode()));
  assert(newCode() !== newCode());
  assertEquals(safeTelegramTarget("https://t.me/elyna_test", "Coucou, vu ta bio"), "https://t.me/elyna_test?text=Coucou%2C%20vu%20ta%20bio");
  assertEquals(safeTelegramTarget("https://evil.example/x", null), null);
  assertEquals(safeTelegramTarget("http://t.me/elyna_test", null), null);
});

Deno.test("migration : RLS, aucune écriture client, aucune donnée personnelle dans les clics", () => {
  const sql = Deno.readTextFileSync(new URL("../../supabase/migrations/20261220090000_acquisition_tracking.sql", import.meta.url));
  assert(/alter table public\.acquisition_links enable row level security/i.test(sql));
  assert(/alter table public\.acquisition_clicks enable row level security/i.test(sql));
  assert(/revoke insert, update, delete on public\.acquisition_links, public\.acquisition_clicks from anon, authenticated/i.test(sql));
  assert(/revoke all on function public\.track_acquisition_click\(text\) from public, anon, authenticated/i.test(sql));
  const clicks = sql.match(/create table if not exists public\.acquisition_clicks \(([\s\S]*?)\);/i)![1];
  assert(!/\b(ip|user_agent|device|country|tg_|chat_id|username)\b/i.test(clicks), clicks);
  assert(!/\b(update|delete from|truncate)\b/i.test(sql.replace(/--.*$/gm, "").replace(/revoke[^;]*;/gi, "").replace(/on delete (cascade|set null)/gi, "")));
});
