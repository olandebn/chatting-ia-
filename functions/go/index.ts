// Relais IA V4 — redirection des liens d'offre avec comptage des clics.
// GET /functions/v1/go?c=<code>  →  302 vers la page Dropp.fans enregistrée pour ce code.
// Public (verify_jwt=false) : ne révèle rien, n'accepte que des codes existants,
// ne redirige que vers dropp.fans (contrainte en base + vérification ici). Aucune donnée personnelle stockée.
import { createClient } from "npm:@supabase/supabase-js@2";
import { safeTelegramTarget } from "./targets.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const FALLBACK = "https://dropp.fans/";

export function safeTarget(url: unknown): string | null {
  try {
    const u = new URL(String(url));
    return u.protocol === "https:" && (u.hostname === "dropp.fans" || u.hostname.endsWith(".dropp.fans")) ? u.toString() : null;
  } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method !== "GET" && req.method !== "HEAD") return new Response("method not allowed", { status: 405 });
  const params = new URL(req.url).searchParams;
  // ?a=<code> : lien de provenance (bio, story…). Clic compté sans donnée personnelle, robots d'aperçu exclus.
  const acq = params.get("a");
  if (acq !== null) {
    if (!/^[A-Za-z0-9_-]{10,32}$/.test(acq)) return new Response("lien inconnu", { status: 404 });
    const ua0 = req.headers.get("user-agent") ?? "";
    const bot = req.method === "HEAD" || /TelegramBot|bot|crawler|spider|preview|facebookexternalhit|instagram.*preview/i.test(ua0);
    let dest: string | null = null;
    if (bot) {
      const { data } = await db.from("acquisition_links").select("target_url,prefill").eq("code", acq).eq("active", true).maybeSingle();
      dest = safeTelegramTarget(data?.target_url, data?.prefill);
    } else {
      const { data, error } = await db.rpc("track_acquisition_click", { p_code: acq });
      if (error) console.error("track_acquisition_click", error.message);
      dest = safeTelegramTarget((data as any)?.target_url, (data as any)?.prefill);
    }
    if (!dest) return new Response("lien inconnu", { status: 404 });
    return new Response(null, { status: 302, headers: { Location: dest, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
  }
  const code = params.get("c") ?? "";
  if (!/^[A-Za-z0-9_-]{10,32}$/.test(code)) return Response.redirect(FALLBACK, 302);
  // Les robots d'aperçu (Telegram, etc.) font des HEAD/GET sans être un humain : on ne les compte pas.
  const ua = req.headers.get("user-agent") ?? "";
  const isPreviewBot = req.method === "HEAD" || /TelegramBot|bot|crawler|spider|preview/i.test(ua);
  let target: string | null = null;
  if (isPreviewBot) {
    const { data } = await db.from("tracked_links").select("target_url").eq("code", code).maybeSingle();
    target = safeTarget(data?.target_url);
  } else {
    const { data, error } = await db.rpc("track_link_click", { p_code: code });
    if (error) console.error("track_link_click", error.message);
    target = safeTarget(data);
  }
  return new Response(null, { status: 302, headers: { Location: target ?? FALLBACK, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
});
