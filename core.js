// Relais IA V6 — client Supabase, état partagé et appels aux API existantes.
// Aucun secret ici : seule la clé publique (publishable) est utilisée ; les écritures sensibles passent par les Edge Functions.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { toast, esc, $$, nf } from "./ui.js";

export const SUPABASE_URL = "https://owbcnkcuxcgsawjqkssk.supabase.co";
const SUPABASE_KEY = "sb_publishable_8vsVUoNdH8ga_LzWX6OynQ_HO2QRPIE";
export const BRAND = "Relais IA";
export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { flowType: "pkce", detectSessionInUrl: true, persistSession: true } });

export const state = { session: null, overview: null, settings: null, selectedChat: null, statsRange: "7d", counts: {} };

export function fail(e) { console.error(e); toast(e?.message ?? String(e), true); }

async function fnError(error) {
  let msg = error.message;
  try { const j = await error.context.json(); msg = j.error || msg; } catch (_) { /* corps non JSON */ }
  return new Error(msg);
}
/** Edge Function « api » (actions serveur, contrôles de permission côté serveur). */
export async function api(action, body = {}) {
  const { data, error } = await sb.functions.invoke("api", { body: { action, ...body } });
  if (error) throw await fnError(error);
  return data;
}
export async function q(promise) {
  const { data, error } = await promise;
  if (error) throw new Error(error.message);
  return data;
}
export async function previewSalesCall(action, extra = {}) {
  const { data, error } = await sb.functions.invoke("preview-sales", { body: extra instanceof FormData ? extra : { action, ...extra } });
  if (error) throw await fnError(error);
  if (data?.error) throw new Error(data.error);
  return data;
}
export async function mediaCatalogCall(body) {
  const { data, error } = await sb.functions.invoke("media-catalog", { body });
  if (error) throw await fnError(error);
  if (data?.error) throw new Error(data.error);
  return data;
}

export const MODES = {
  observation: { label: "Observation", short: "Aucune réponse envoyée", color: "var(--obs)",
    banner: "L'assistant lit tes discussions et prépare ses statistiques, mais n'envoie rien. Idéal pour commencer." },
  validation: { label: "Validation", short: "Tu valides chaque brouillon", color: "var(--val)",
    banner: "Chaque réponse est préparée en brouillon. Tu la reçois dans ton Telegram (boutons Envoyer / Ignorer) et sur la vue d'ensemble." },
  auto: { label: "Automatique", short: "Réponses après le délai choisi", color: "var(--auto)",
    banner: "L'assistant répond seul, après un délai tiré au hasard dans la plage choisie. Dès que tu réponds toi-même, il se met en pause dans cette discussion." },
};
export const MODE_KEYS = ["observation", "validation", "auto"];
export const DELAYS = [
  [60, 300, "1–5 min"], [300, 900, "5–15 min"], [900, 1800, "15–30 min"], [1800, 3600, "30–60 min"],
  [3600, 7200, "1–2 h"], [7200, 14400, "2–4 h"], [14400, 28800, "4–8 h"], [28800, 43200, "8–12 h"],
];
export const CONTACT_STATUSES = {
  ACTIVE: ["Discussion normale", "info"], INTERESTED: ["Intéressé", "ok"], OFFER_SENT: ["Offre présentée", "info"],
  OFFER_DECLINED: ["Offre refusée", "warn"], COMMERCIAL_OPTOUT: ["Plus de sollicitations", "warn"], CUSTOMER: ["Client", "ok"],
  DO_NOT_CONTACT: ["Ne plus contacter", "err"], NOT_PAID: ["Pas payé", "warn"],
};
/** Catégories que le propriétaire peut choisir lui-même (« Client » vient d'un paiement confirmé, jamais d'un clic). */
export const OWNER_CATEGORIES = ["ACTIVE", "INTERESTED", "OFFER_DECLINED", "COMMERCIAL_OPTOUT", "NOT_PAID", "DO_NOT_CONTACT"];
export const ORDER_STATUSES = { offered: "En attente de paiement", paid: "Payée", delivered: "Payée et livrée", delivery_failed: "Payée, livraison en échec", refunded: "Remboursée", cancelled: "Annulée" };
export const ORDER_TONES = { offered: "warn", paid: "ok", delivered: "ok", delivery_failed: "err", refunded: "", cancelled: "" };
/** Statuts confirmés par Telegram (le serveur ne les pose qu'après successful_payment ou achat de média payant). */
export const PAID_STATUSES = ["paid", "delivered", "delivery_failed"];

export function setMode(mode) { document.body.dataset.mode = mode || "observation"; }
export const isAdmin = () => !!state.overview?.profile?.is_admin;

export async function loadAccount() {
  const [overview, settings] = await Promise.all([
    q(sb.rpc("my_overview")),
    q(sb.from("bot_settings").select("*").maybeSingle()),
  ]);
  state.overview = overview;
  state.settings = settings;
  setMode(settings?.mode);
}
export async function saveSettings(patch, msg = "Réglages enregistrés") {
  const data = await q(sb.from("bot_settings").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", state.overview.profile.id).select().single());
  state.settings = data;
  if (msg) toast(msg);
  return data;
}

/**
 * Réglages Stars + budget IA (Edge Function, administrateur). Le serveur réécrit TOUS ces champs à chaque appel :
 * on relit la ligne enregistrée puis on renvoie l'ensemble fusionné, pour qu'une page ne vide jamais les champs de l'autre.
 */
export async function saveStarsSettingsMerged(patch) {
  const cur = await q(sb.from("bot_settings").select("stars_enabled,stars_terms_text,stars_support_text,ai_daily_max_calls,ai_daily_budget_usd,ai_price_per_mtok").maybeSingle()) || {};
  const body = {
    stars_enabled: !!cur.stars_enabled, stars_terms_text: cur.stars_terms_text ?? null, stars_support_text: cur.stars_support_text ?? null,
    ai_daily_max_calls: cur.ai_daily_max_calls ?? null, ai_daily_budget_usd: cur.ai_daily_budget_usd ?? null, ai_price_per_mtok: cur.ai_price_per_mtok ?? null,
    ...patch,
  };
  const r = await api("stars_settings_save", body);
  state.settings = Object.assign(state.settings ?? {}, r.settings);
  return r.settings;
}

export function tgLink() {
  const ov = state.overview;
  if (!ov?.bot_username || !ov?.telegram?.link_code) return null;
  return `https://t.me/${encodeURIComponent(ov.bot_username)}?start=${encodeURIComponent(ov.telegram.link_code)}`;
}
export function chatStatus(c, s) {
  if (c.ai_stopped) return "IA arrêtée par le contact (/stopai)";
  if (c.paused_until && new Date(c.paused_until) > new Date()) return `En pause jusqu'à ${new Date(c.paused_until).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
  const m = c.mode_override ?? s?.mode;
  return m === "off" ? "IA désactivée" : MODES[m]?.label ?? m ?? "";
}
export const money = (cents) => new Intl.NumberFormat("fr-FR", { style: "currency", currency: "EUR" }).format((Number(cents) || 0) / 100);

// ---------- Widgets partagés ----------
export function lever(current, id = "lever") {
  const pos = Math.max(0, MODE_KEYS.indexOf(current));
  return `<div class="lever" id="${id}" data-pos="${pos}" role="radiogroup" aria-label="Mode de réponse">
    <div class="lever-knob" aria-hidden="true"></div>
    ${MODE_KEYS.map((k) => `<button type="button" role="radio" aria-checked="${k === current}" data-mode="${k}">
      <strong><i style="background:${MODES[k].color}"></i>${MODES[k].label}</strong><span>${MODES[k].short}</span></button>`).join("")}
  </div>`;
}
export function bindLever(el, onChange) {
  $$("button", el).forEach((b) => b.addEventListener("click", () => {
    const m = b.dataset.mode;
    el.dataset.pos = MODE_KEYS.indexOf(m);
    $$("button", el).forEach((x) => x.setAttribute("aria-checked", String(x === b)));
    onChange(m);
  }));
}

export function planCard(p, current) {
  const feats = [`${nf.format(p.msg_quota)} réponses IA par période`, "Modes, délais et pause automatique", "Statistiques et conversations"];
  if (p.learning) feats.push("Apprentissage du style");
  if (p.buy) feats.push("Liens de vente");
  return `<div class="plan ${current === p.id ? "current" : ""}">
    <div class="row" style="justify-content:space-between"><h3>${esc(p.name)}</h3>${current === p.id ? `<span class="badge ok">Ton abonnement</span>` : ""}</div>
    <div class="price">${esc(p.price_label ?? "")}</div>
    <p class="muted small" style="margin:0">${esc(p.description ?? "")}</p>
    <ul>${feats.map((f) => `<li>${f}</li>`).join("")}</ul></div>`;
}

