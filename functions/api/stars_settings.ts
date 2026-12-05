// Relais IA — enregistrement des réglages Stars et budget IA (logique pure, testable).
// Ces colonnes de bot_settings ne sont PAS modifiables depuis le navigateur (droits UPDATE par colonne) :
// l'écriture passe par l'Edge Function api, réservée aux administrateurs, avec validation côté serveur.

export type StarsSettings = {
  stars_enabled: boolean;
  stars_terms_text: string | null;
  stars_support_text: string | null;
  ai_daily_max_calls: number | null;
  ai_daily_budget_usd: number | null;
  ai_price_per_mtok: string | null;
  stars_test_tg_user_id?: number | null;
};

export const STARS_SETTINGS_COLUMNS = "stars_enabled,stars_terms_text,stars_support_text,ai_daily_max_calls,ai_daily_budget_usd,ai_price_per_mtok,stars_test_tg_user_id,updated_at";

const PRICE = /^\s*\d+(\.\d+)?\s*\/\s*\d+(\.\d+)?\s*$/;

function text(v: unknown, field: string): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string") throw new Error(`${field} : texte attendu`);
  const t = v.trim();
  if (t.length > 600) throw new Error(`${field} : 600 caractères maximum`);
  return t || null;
}
function num(v: unknown, field: string, integer: boolean): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${field} : nombre positif attendu`);
  if (integer && !Number.isInteger(n)) throw new Error(`${field} : nombre entier attendu`);
  if (n > 1_000_000) throw new Error(`${field} : valeur trop grande`);
  return n;
}

/** Valide et normalise les réglages envoyés par le tableau de bord. Lève une erreur lisible si invalide. */
export function validateStarsSettings(b: Record<string, unknown>): StarsSettings {
  if (typeof b.stars_enabled !== "boolean") throw new Error("stars_enabled : vrai/faux attendu");
  const price = text(b.ai_price_per_mtok, "Tarif IA");
  if (price && !PRICE.test(price)) throw new Error("Tarif attendu sous la forme entrée/sortie, ex. 0.8/4");
  return {
    stars_enabled: b.stars_enabled,
    stars_terms_text: text(b.stars_terms_text, "Conditions d'achat"),
    stars_support_text: text(b.stars_support_text, "Réponse à /paysupport"),
    ai_daily_max_calls: num(b.ai_daily_max_calls, "Appels IA max / jour", true),
    ai_daily_budget_usd: num(b.ai_daily_budget_usd, "Budget IA / jour", false),
    ai_price_per_mtok: price ? price.replace(/\s+/g, "") : null,
    // Champ facultatif : absent = inchangé. Identifiant Telegram du compte de test, saisi explicitement.
    ...("stars_test_tg_user_id" in b ? { stars_test_tg_user_id: tgId(b.stars_test_tg_user_id) } : {}),
  };
}
function tgId(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error("Identifiant Telegram de test : nombre entier positif attendu (identifiant du compte, pas @pseudo)");
  return n;
}

export type SaveDeps = {
  isAdmin(uid: string): Promise<boolean>;
  /** Met à jour la ligne de CET utilisateur uniquement et renvoie la ligne réellement enregistrée. */
  update(uid: string, patch: StarsSettings & { updated_at: string }): Promise<Record<string, unknown> | null>;
};

export type SaveResult = { status: 200; settings: Record<string, unknown> } | { status: 400 | 403 | 404; error: string };

export async function saveStarsSettings(deps: SaveDeps, uid: string, body: Record<string, unknown>): Promise<SaveResult> {
  if (!(await deps.isAdmin(uid))) return { status: 403, error: "Accès refusé : réservé aux administrateurs" };
  let patch: StarsSettings;
  try { patch = validateStarsSettings(body); } catch (e) { return { status: 400, error: (e as Error).message }; }
  const row = await deps.update(uid, { ...patch, updated_at: new Date().toISOString() });
  if (!row) return { status: 404, error: "Réglages introuvables pour ce compte" };
  return { status: 200, settings: row };
}
