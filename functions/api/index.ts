// Relais IA — actions du tableau de bord qui passent par Telegram ou le service role
import { authUser, CORS, db, json, loadAccount, sendBusiness, tg, cfg, setCfg, SUPABASE_URL } from "./core.ts";
import { reconcileStars, sendTestOffer } from "../worker/stars_db.ts";
import { saveStarsSettings, STARS_SETTINGS_COLUMNS } from "./stars_settings.ts";

const ALLOWED_UPDATES = [
  "message", "callback_query", "business_connection", "business_message",
  "edited_business_message", "deleted_business_messages",
  "pre_checkout_query", "purchased_paid_media",
];

async function isAdmin(uid: string) {
  const { data } = await db.from("profiles").select("is_admin").eq("id", uid).maybeSingle();
  return !!data?.is_admin;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const user = await authUser(req);
  if (!user) return json({ error: "Non connecté" }, 401);
  const body = await req.json().catch(() => ({}));
  const action = body.action as string;
  const uid = user.id;

  try {
    switch (action) {
      // ----- Brouillons -----
      case "send_draft": {
        const { data: r } = await db.from("replies").select("*").eq("id", body.reply_id).eq("user_id", uid).maybeSingle();
        if (!r || r.status !== "draft") return json({ error: "Brouillon introuvable" }, 404);
        const text = String(body.text ?? r.draft_text ?? "").trim();
        if (!text) return json({ error: "Message vide" }, 400);
        const a = await loadAccount(uid);
        const { data: chat } = await db.from("chats").select("*").eq("id", r.chat_id).maybeSingle();
        if (!a || !chat) return json({ error: "Discussion introuvable" }, 404);
        if (a.quota_used >= a.plan.msg_quota) return json({ error: "Quota de messages atteint" }, 402);
        if (!a.connection?.can_reply) return json({ error: "Telegram Business non connecté ou sans droit de réponse" }, 400);
        await sendBusiness(a, chat, text, r.id);
        return json({ ok: true });
      }
      case "discard_draft": {
        await db.from("replies").update({ status: "cancelled" }).eq("id", body.reply_id).eq("user_id", uid).eq("status", "draft");
        return json({ ok: true });
      }

      // ----- Discussions -----
      case "clear_chat_memory": {
        const { data: chat } = await db.from("chats").select("id").eq("id", body.chat_id).eq("user_id", uid).maybeSingle();
        if (!chat) return json({ error: "Discussion introuvable" }, 404);
        await db.from("messages").delete().eq("chat_id", chat.id);
        await db.from("replies").update({ status: "cancelled" }).eq("chat_id", chat.id).in("status", ["scheduled", "draft"]);
        return json({ ok: true });
      }
      case "cancel_scheduled": {
        await db.from("replies").update({ status: "cancelled", error: "Annulée depuis le tableau de bord" })
          .eq("chat_id", body.chat_id).eq("user_id", uid).eq("status", "scheduled");
        return json({ ok: true });
      }

      // ----- Telegram Stars : réglages de vente et budget IA (administrateur uniquement) -----
      case "stars_settings_save": {
        const r = await saveStarsSettings({
          isAdmin,
          async update(id, patch) {
            const { data, error } = await db.from("bot_settings").update(patch).eq("user_id", id).select(STARS_SETTINGS_COLUMNS).maybeSingle();
            if (error) throw new Error(error.message);
            return data;
          },
        }, uid, body);
        return r.status === 200 ? json({ ok: true, settings: r.settings }) : json({ error: r.error }, r.status);
      }
      // ----- Telegram Stars : vérification d'un achat auprès de l'historique officiel du bot -----
      case "stars_reconcile": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé : réservé aux administrateurs" }, 403);
        return json(await reconcileStars(uid));
      }
      // ----- Telegram Stars : envoi MANUEL d'une offre au seul compte de test autorisé -----
      case "stars_send_test_offer": {
        const chatId = Number(body.chat_id), offerId = Number(body.offer_id);
        if (!Number.isInteger(chatId) || !Number.isInteger(offerId)) return json({ error: "Paramètres invalides" }, 400);
        const r = await sendTestOffer(uid, await isAdmin(uid), chatId, offerId);
        return r.ok ? json(r) : json({ error: r.error, order_id: (r as any).order_id ?? null, telegram_message_id: (r as any).telegram_message_id ?? null }, r.status);
      }
      // ----- Telegram Stars : contact de test (un seul à la fois, administrateur uniquement) -----
      case "stars_test_set": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé : réservé aux administrateurs" }, 403);
        const chatId = Number(body.chat_id);
        if (!Number.isInteger(chatId) || typeof body.on !== "boolean") return json({ error: "Paramètres invalides" }, 400);
        const { data: chat } = await db.from("chats").select("id,tg_chat_id,do_not_contact").eq("id", chatId).eq("user_id", uid).maybeSingle();
        if (!chat) return json({ error: "Contact introuvable" }, 404);
        const { data: st } = await db.from("bot_settings").select("stars_test_tg_user_id").eq("user_id", uid).maybeSingle();
        if (body.on && Number(chat.tg_chat_id) !== Number(st?.stars_test_tg_user_id ?? 0))
          return json({ error: "Seul le compte Telegram de test explicitement autorisé peut être marqué comme contact de test." }, 400);
        if (body.on && chat.do_not_contact) return json({ error: "Ce contact a demandé à ne plus être contacté : il ne peut pas servir de contact de test." }, 400);
        if (body.on) await db.from("chats").update({ stars_test: false }).eq("user_id", uid).eq("stars_test", true).neq("id", chatId);
        const { data: row, error } = await db.from("chats").update({ stars_test: body.on }).eq("id", chatId).eq("user_id", uid).select("id,stars_test").single();
        if (error) throw new Error(error.message);
        return json({ ok: true, chat_id: row.id, stars_test: row.stars_test });
      }
      // ----- Telegram Stars : remboursement à l'initiative du propriétaire -----
      case "stars_refund": {
        const { data: o } = await db.from("star_orders").select("id,status,delivery,telegram_payment_charge_id,payer_tg_id,star_count,chat_id")
          .eq("id", String(body.order_id ?? "")).eq("user_id", uid).maybeSingle();
        if (!o) return json({ error: "Commande introuvable" }, 404);
        if (!["paid", "delivered", "delivery_failed"].includes(o.status)) return json({ error: "Seule une commande payée peut être remboursée" }, 400);
        // Les achats de médias payants (sendPaidMedia) ne fournissent pas d'identifiant de paiement remboursable par le bot.
        if (o.delivery !== "invoice_link" || !o.telegram_payment_charge_id || o.telegram_payment_charge_id.startsWith("paid_media:") || !o.payer_tg_id)
          return json({ error: "Remboursement automatique impossible pour cet achat (média payant Telegram) : à traiter depuis Telegram." }, 400);
        try {
          await tg("refundStarPayment", { user_id: o.payer_tg_id, telegram_payment_charge_id: o.telegram_payment_charge_id });
        } catch (e) {
          await db.from("star_payment_events").insert({ user_id: uid, order_id: o.id, kind: "refund_failed", detail: { error: String((e as Error).message).slice(0, 200) } });
          return json({ error: "Telegram a refusé le remboursement : " + String((e as Error).message).slice(0, 150) }, 400);
        }
        await db.from("star_orders").update({ status: "refunded", refunded_at: new Date().toISOString() }).eq("id", o.id);
        await db.from("star_payment_events").insert({ user_id: uid, order_id: o.id, kind: "refund_requested", star_count: o.star_count });
        await db.from("funnel_events").insert({ user_id: uid, chat_id: o.chat_id, kind: "stars_refunded", detail: { order_id: o.id, star_count: o.star_count } });
        return json({ ok: true });
      }

      // ----- Telegram -----
      case "refresh_rights": {
        const a = await loadAccount(uid);
        if (!a?.connection) return json({ error: "Aucune connexion Telegram Business reçue pour l'instant" }, 404);
        const bc = await tg("getBusinessConnection", { business_connection_id: a.connection.id });
        const can_reply = bc.rights ? !!bc.rights.can_reply : !!bc.can_reply;
        await db.from("business_connections").update({ can_reply, is_enabled: !!bc.is_enabled, updated_at: new Date().toISOString() })
          .eq("id", a.connection.id);
        return json({ ok: true, can_reply, is_enabled: !!bc.is_enabled });
      }
      case "unlink_telegram": {
        await db.from("telegram_links").update({
          telegram_user_id: null, telegram_username: null, telegram_name: null, linked_at: null,
          link_code: crypto.randomUUID().replaceAll("-", "").slice(0, 20),
        }).eq("user_id", uid);
        return json({ ok: true });
      }

      // ----- RGPD -----
      case "delete_my_data": {
        await db.from("chats").delete().eq("user_id", uid); // cascade : messages, réponses
        await db.from("examples").delete().eq("user_id", uid);
        await db.from("instructions").delete().eq("user_id", uid);
        await db.from("links").delete().eq("user_id", uid);
        return json({ ok: true });
      }
      case "delete_account": {
        await db.auth.admin.deleteUser(uid); // cascade sur toutes les tables
        return json({ ok: true });
      }

      // ----- Admin -----
      case "admin_status": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé" }, 403);
        const token = await cfg("telegram_bot_token");
        let webhook: any = null;
        if (token) webhook = await tg("getWebhookInfo", {}).catch((e) => ({ error: String(e.message) }));
        return json({
          bot_username: await cfg("bot_username"),
          has_token: !!token,
          has_anthropic_key: !!(await cfg("anthropic_api_key")),
          model: await cfg("anthropic_model"),
          ai_provider: (await cfg("ai_provider")) || "anthropic",
          has_openai_key: !!Deno.env.get("OPENAI_API_KEY"),
          openai_model: (await cfg("openai_model")) || "gpt-5.4-mini",
          has_notrack_key: !!Deno.env.get("NOTRACK_API_KEY"),
          webhook,
        });
      }
      case "admin_save": {
        if (!(await isAdmin(uid))) return json({ error: "Accès refusé" }, 403);
        const out: any = {};
        if (body.anthropic_api_key) {
          const key = String(body.anthropic_api_key).trim();
          const model = String(body.anthropic_model || (await cfg("anthropic_model")) || "claude-haiku-5-5");
          const r = await fetch("https://api.anthropic.com/v1/messages", {
            method: "POST",
            headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
            body: JSON.stringify({ model, max_tokens: 5, messages: [{ role: "user", content: "Réponds OK" }] }),
          });
          if (!r.ok) {
            const j = await r.json().catch(() => ({}));
            return json({ error: `Clé ou modèle Anthropic refusé : ${j?.error?.message ?? r.status}` }, 400);
          }
          await setCfg("anthropic_api_key", key);
          out.anthropic = "ok";
        }
        if (body.anthropic_model) { await setCfg("anthropic_model", String(body.anthropic_model).trim()); out.model = "ok"; }
        if (body.openai_model) {
          const model = String(body.openai_model).trim();
          if (!["gpt-5.4-mini", "gpt-5.4"].includes(model))
            return json({ error: "Modèle OpenAI non autorisé" }, 400);
          await setCfg("openai_model", model);
          out.openai_model = "ok";
        }
        if (body.ai_provider) {
          const provider = String(body.ai_provider).trim();
          if (!["anthropic", "openai", "notrack"].includes(provider))
            return json({ error: "Fournisseur IA inconnu" }, 400);
          if (provider === "openai" && !Deno.env.get("OPENAI_API_KEY"))
            return json({ error: "Définis d'abord OPENAI_API_KEY dans les secrets Supabase Edge Functions" }, 400);
          if (provider === "notrack" && !Deno.env.get("NOTRACK_API_KEY"))
            return json({ error: "Ajoute NOTRACK_API_KEY dans Supabase Edge Functions → Secrets" }, 400);
          if (provider === "anthropic" && !(await cfg("anthropic_api_key")))
            return json({ error: "Aucune clé Anthropic configurée" }, 400);
          await setCfg("ai_provider", provider);
          out.ai_provider = provider;
        }
        if (body.telegram_bot_token) {
          const token = String(body.telegram_bot_token).trim();
          const me = await tg("getMe", {}, token);
          if (!me.can_connect_to_business) {
            return json({ error: "Ce bot n'a pas le mode Business activé. Dans @BotFather : Bot Settings → Business Mode → Turn on." }, 400);
          }
          await tg("setWebhook", {
            url: `${SUPABASE_URL}/functions/v1/telegram-webhook`,
            secret_token: await cfg("webhook_secret"),
            allowed_updates: ALLOWED_UPDATES,
            drop_pending_updates: true,
          }, token);
          await tg("setMyCommands", {
            commands: [
              { command: "learn", description: "Enseigner une consigne de style" },
              { command: "status", description: "État de ton assistant" },
              { command: "terms", description: "Conditions d'achat (Telegram Stars)" },
              { command: "paysupport", description: "Aide pour un paiement en Stars" },
            ],
          }, token).catch(() => {});
          await setCfg("telegram_bot_token", token);
          await setCfg("bot_username", me.username);
          out.bot_username = me.username;
        }
        return json({ ok: true, ...out });
      }
      default:
        return json({ error: "Action inconnue" }, 400);
    }
  } catch (e) {
    console.error(action, e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
