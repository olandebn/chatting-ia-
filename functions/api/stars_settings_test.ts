// Tests : enregistrement des réglages Stars via l'Edge Function (administrateur uniquement, validation serveur).
import { assertEquals } from "jsr:@std/assert@1";
import { saveStarsSettings, validateStarsSettings } from "./stars_settings.ts";

const ADMIN = "admin-uid", USER = "user-uid";
function fakeDb() {
  const rows: Record<string, Record<string, unknown>> = {
    [ADMIN]: { stars_enabled: false, mode: "manual", debounce_seconds: 4 },
    [USER]: { stars_enabled: false, mode: "manual", debounce_seconds: 4 },
  };
  const writes: string[] = [];
  return {
    rows, writes,
    deps: {
      isAdmin: async (uid: string) => uid === ADMIN,
      update: async (uid: string, patch: Record<string, unknown>) => { writes.push(uid); if (!rows[uid]) return null; Object.assign(rows[uid], patch); return { ...rows[uid] }; },
    },
  };
}
const body = { stars_enabled: true, stars_terms_text: "  Contenus numériques. Aide : /paysupport ", stars_support_text: "", ai_daily_max_calls: "200", ai_daily_budget_usd: 1.5, ai_price_per_mtok: "0.8 / 4" };

Deno.test("Réglages Stars : un administrateur enregistre, la ligne renvoyée est celle réellement écrite", async () => {
  const f = fakeDb();
  const r = await saveStarsSettings(f.deps, ADMIN, body);
  assertEquals(r.status, 200);
  if (r.status !== 200) return;
  assertEquals(r.settings.stars_enabled, true);
  assertEquals(f.rows[ADMIN].stars_enabled, true);
  assertEquals(f.rows[ADMIN].stars_terms_text, "Contenus numériques. Aide : /paysupport");
  assertEquals(f.rows[ADMIN].stars_support_text, null);
  assertEquals(f.rows[ADMIN].ai_daily_max_calls, 200);
  assertEquals(f.rows[ADMIN].ai_price_per_mtok, "0.8/4");
  // Les autres réglages ne sont pas touchés.
  assertEquals(f.rows[ADMIN].mode, "manual");
  assertEquals(f.rows[ADMIN].debounce_seconds, 4);
  // Désactivation : le statut suit la valeur enregistrée.
  const off = await saveStarsSettings(f.deps, ADMIN, { ...body, stars_enabled: false });
  assertEquals(off.status === 200 && off.settings.stars_enabled, false);
});

Deno.test("Réglages Stars : un utilisateur non administrateur est refusé et rien n'est écrit", async () => {
  const f = fakeDb();
  const r = await saveStarsSettings(f.deps, USER, body);
  assertEquals(r.status, 403);
  assertEquals(f.writes.length, 0);
  assertEquals(f.rows[USER].stars_enabled, false);
});

Deno.test("Réglages Stars : valeurs invalides refusées côté serveur, sans écriture", async () => {
  const f = fakeDb();
  for (const bad of [
    { ...body, stars_enabled: "true" },
    { ...body, ai_price_per_mtok: "gratuit" },
    { ...body, ai_daily_max_calls: -1 },
    { ...body, ai_daily_max_calls: 2.5 },
    { ...body, ai_daily_budget_usd: "abc" },
    { ...body, stars_terms_text: "x".repeat(601) },
    { ...body, stars_support_text: 42 },
  ]) assertEquals((await saveStarsSettings(f.deps, ADMIN, bad)).status, 400);
  assertEquals(f.writes.length, 0);
});

Deno.test("Réglages Stars : seuls les champs autorisés sont transmis à la base", () => {
  const p = validateStarsSettings({ ...body, user_id: "autre", mode: "auto", is_admin: true } as Record<string, unknown>);
  assertEquals(Object.keys(p).sort(), ["ai_daily_budget_usd", "ai_daily_max_calls", "ai_price_per_mtok", "stars_enabled", "stars_support_text", "stars_terms_text"]);
});

Deno.test("Réglages Stars : champs vides = illimité / sans texte", () => {
  const p = validateStarsSettings({ stars_enabled: false, ai_daily_max_calls: "", ai_daily_budget_usd: null, ai_price_per_mtok: "" });
  assertEquals([p.ai_daily_max_calls, p.ai_daily_budget_usd, p.ai_price_per_mtok, p.stars_terms_text], [null, null, null, null]);
});

Deno.test("Réglages Stars : identifiant Telegram de test validé, absent = inchangé", async () => {
  assertEquals(validateStarsSettings({ stars_enabled: false, stars_test_tg_user_id: "7000001" }).stars_test_tg_user_id, 7000001);
  assertEquals(validateStarsSettings({ stars_enabled: false, stars_test_tg_user_id: "" }).stars_test_tg_user_id, null);
  assertEquals("stars_test_tg_user_id" in validateStarsSettings({ stars_enabled: false }), false);
  const f = fakeDb();
  for (const bad of ["@moncompte", "-5", "1.5", "abc"]) assertEquals((await saveStarsSettings(f.deps, ADMIN, { ...body, stars_test_tg_user_id: bad })).status, 400);
  assertEquals((await saveStarsSettings(f.deps, USER, { ...body, stars_test_tg_user_id: "7000001" })).status, 403);
  assertEquals(f.writes.length, 0);
});
