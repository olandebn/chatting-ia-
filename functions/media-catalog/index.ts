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
      // Photo ajoutée directement à une offre Stars : toujours « payante », jamais envoyée gratuitement par l'IA.
      const offerId = Number(form.get("offer_id")) || null;
      let offerPos = 0;
      if (offerId) {
        const { data: o } = await db.from("star_offers").select("id,required_media,star_offer_media(position)").eq("id", offerId).eq("user_id", uid).maybeSingle();
        if (!o) return json({ error: "Offre inconnue" }, 400);
        const links = (o as any).star_offer_media ?? [];
        if (links.length >= Number((o as any).required_media)) return json({ error: `Cette offre contient déjà ses ${(o as any).required_media} photo(s)` }, 400);
        offerPos = links.reduce((mx: number, l: any) => Math.max(mx, Number(l.position) + 1), 0);
      }
      const tier = offerId || form.get("tier") === "paid" ? "paid" : "free";
      const caption = String(form.get("caption") ?? "").trim().slice(0, 300) || null;
      const description = String(form.get("description") ?? "").trim().slice(0, 300) || null;
      const linkId = Number(form.get("link_id")) || null;
      if (linkId) {
        const { data: l } = await db.from("links").select("id").eq("id", linkId).eq("user_id", uid).maybeSingle();
        if (!l) return json({ error: "Lien inconnu" }, 400);
      }
      const path = `${uid}/catalog/${crypto.randomUUID()}.${ext}`;
      const { error: up } = await db.storage.from(BUCKET).upload(path, file, { contentType: file.type, upsert: false });
      if (up) return json({ error: "Envoi du fichier impossible" }, 500);
      const { count } = await db.from("media_items").select("id", { count: "exact", head: true }).eq("user_id", uid);
      const { data: item, error } = await db.from("media_items").insert({ user_id: uid, storage_path: path, kind: "photo", tier, caption, description, link_id: linkId, position: count ?? 0 }).select("id").single();
      if (error || !item) { await db.storage.from(BUCKET).remove([path]); return json({ error: "Enregistrement impossible" }, 500); }
      if (offerId) {
        const { error: lerr } = await db.from("star_offer_media").insert({ offer_id: offerId, media_id: item.id, position: offerPos });
        if (lerr) return json({ ok: true, id: item.id, warning: "Photo ajoutée à la bibliothèque mais pas à l'offre : " + lerr.message });
      }
      return json({ ok: true, id: item.id, offer_id: offerId });
    }

    const body = await req.json().catch(() => ({}));
    if (body.action === "list") {
      const { data } = await db.from("media_items").select("id,storage_path,kind,tier,caption,description,link_id,active,position,created_at,star_offer_media(offer_id)").eq("user_id", uid).order("position").order("id");
      // Fichiers absents du stockage : signalés au propriétaire (le worker ne les propose plus). Rien n'est modifié.
      const { data: miss, error: missErr } = await db.rpc("media_storage_missing", { p_user: uid });
      const missing = missErr ? null : new Set((miss ?? []).map((x: any) => Number(typeof x === "object" && x ? Object.values(x)[0] : x)));
      const items = await Promise.all((data ?? []).map(async (m: any) => {
        const { data: s } = await db.storage.from(BUCKET).createSignedUrl(m.storage_path, 300);
        const { count } = await db.from("media_send_history").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("media_ref", m.storage_path).eq("delivery_status", "sent");
        const { star_offer_media: so, ...rest } = m;
        return { ...rest, offer_ids: (so ?? []).map((x: any) => x.offer_id), url: s?.signedUrl ?? null, missing: !!missing?.has(Number(m.id)), sent_count: count ?? 0 };
      }));
      return json({ items });
    }
    if (body.action === "contact_media") {
      // État de la règle anti-répétition pour un contact : disponibles, déjà vues, inédites, dernière, quota du jour.
      const chatId = Number(body.chat_id);
      const { data: chat } = await db.from("chats").select("id").eq("id", chatId).eq("user_id", uid).maybeSingle();
      if (!chat) return json({ error: "Discussion introuvable" }, 404);
      const [{ data: items }, { data: hist }] = await Promise.all([
        db.from("media_items").select("id,storage_path,caption").eq("user_id", uid).eq("active", true).eq("tier", "free").eq("kind", "photo"),
        db.from("media_send_history").select("media_ref,kind,delivery_status,telegram_message_id,sent_at,sent_day,error").eq("contact_id", chatId).eq("user_id", uid).order("sent_at", { ascending: false }).limit(100),
      ]);
      const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
      const free = (hist ?? []).filter((h: any) => h.kind === "free_preview");
      const seen = new Set(free.filter((h: any) => h.delivery_status !== "failed").map((h: any) => h.media_ref));
      const sent = free.filter((h: any) => h.delivery_status === "sent");
      const sign = async (ref: string) => (await db.storage.from(BUCKET).createSignedUrl(ref, 300)).data?.signedUrl ?? null;
      const history = await Promise.all((hist ?? []).slice(0, 30).map(async (h: any) => ({ ...h, url: h.delivery_status === "sent" ? await sign(h.media_ref) : null })));
      return json({
        available: (items ?? []).length,
        unseen: (items ?? []).filter((m: any) => !seen.has(m.storage_path)).length,
        sent_count: sent.length,
        last_sent: sent[0] ?? null,
        quota_used_today: sent.some((h: any) => h.sent_day === today),
        history,
      });
    }
    if (body.action === "describe") {
      // Description interne (jamais envoyée au contact) : sert à choisir la photo qui correspond à la demande.
      const id = Number(body.id);
      const description = String(body.description ?? "").trim().slice(0, 300) || null;
      const { data: m } = await db.from("media_items").select("id").eq("id", id).eq("user_id", uid).maybeSingle();
      if (!m) return json({ error: "Média introuvable" }, 404);
      const { error } = await db.from("media_items").update({ description }).eq("id", id).eq("user_id", uid);
      if (error) return json({ error: "Enregistrement impossible" }, 500);
      return json({ ok: true, description });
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
