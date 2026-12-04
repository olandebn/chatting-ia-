// Relais IA V4 — catalogue des médias que l'IA peut envoyer (gratuits) ou livrer après paiement confirmé (payants).
// Authentifié (JWT du propriétaire). Les fichiers vont dans le bucket privé relais-preview-media,
// jamais dans le coffre-fort photo. Aucune clé n'est renvoyée au navigateur ; seules des URL signées de 5 min.
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const BUCKET = "relais-preview-media";
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Méthode non autorisée" }, 405);
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = await db.auth.getUser(token);
  const uid = auth?.user?.id;
  if (!uid) return json({ error: "Non authentifié" }, 401);

  try {
    const isForm = (req.headers.get("content-type") ?? "").includes("multipart/form-data");
    if (isForm) {
      const form = await req.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return json({ error: "Fichier manquant" }, 400);
      const ext = TYPES[file.type];
      if (!ext) return json({ error: "Format accepté : JPG, PNG ou WebP" }, 400);
      if (file.size > 5 * 1024 * 1024) return json({ error: "5 Mo maximum" }, 400);
      const tier = form.get("tier") === "paid" ? "paid" : "free";
      const caption = String(form.get("caption") ?? "").trim().slice(0, 300) || null;
      const linkId = Number(form.get("link_id")) || null;
      if (linkId) {
        const { data: l } = await db.from("links").select("id").eq("id", linkId).eq("user_id", uid).maybeSingle();
        if (!l) return json({ error: "Lien inconnu" }, 400);
      }
      const path = `${uid}/catalog/${crypto.randomUUID()}.${ext}`;
      const { error: up } = await db.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (up) return json({ error: "Envoi du fichier impossible" }, 500);
      const { count } = await db.from("media_items").select("id", { count: "exact", head: true }).eq("user_id", uid);
      const { error } = await db.from("media_items").insert({ user_id: uid, storage_path: path, kind: "photo", tier, caption, link_id: linkId, position: count ?? 0 });
      if (error) { await db.storage.from(BUCKET).remove([path]); return json({ error: "Enregistrement impossible" }, 500); }
      return json({ ok: true });
    }

    const body = await req.json().catch(() => ({}));
    if (body.action === "list") {
      const { data } = await db.from("media_items").select("id,storage_path,kind,tier,caption,link_id,active,position,created_at").eq("user_id", uid).order("position").order("id");
      const items = await Promise.all((data ?? []).map(async (m: any) => {
        const { data: s } = await db.storage.from(BUCKET).createSignedUrl(m.storage_path, 300);
        const { count } = await db.from("conversation_actions").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("media_ref", m.storage_path).eq("status", "executed");
        return { ...m, url: s?.signedUrl ?? null, sent_count: count ?? 0 };
      }));
      return json({ items });
    }
    if (body.action === "delete") {
      const id = Number(body.id);
      const { data: m } = await db.from("media_items").select("id,storage_path").eq("id", id).eq("user_id", uid).maybeSingle();
      if (!m) return json({ error: "Média introuvable" }, 404);
      // L'aperçu historique reste configuré dans « Photo d'aperçu » : on ne supprime que les fichiers du catalogue.
      if (m.storage_path.includes("/catalog/")) await db.storage.from(BUCKET).remove([m.storage_path]);
      await db.from("media_items").delete().eq("id", id).eq("user_id", uid);
      return json({ ok: true });
    }
    return json({ error: "Action inconnue" }, 400);
  } catch (e) {
    console.error("media-catalog", (e as Error).message);
    return json({ error: "Erreur interne" }, 500);
  }
});
