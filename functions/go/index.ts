// Relais IA V4 — redirection des liens d'offre avec comptage des clics.
// GET /functions/v1/go?c=<code>  →  302 vers la page Dropp.fans enregistrée pour ce code.
// Public (verify_jwt=false) : ne révèle rien, n'accepte que des codes existants,
// ne redirige que vers dropp.fans (contrainte en base + vérification ici). Aucune donnée personnelle stockée.
import { createClient } from "npm:@supabase/supabase-js@2";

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
  const code = new URL(req.url).searchParams.get("c") ?? "";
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
