-- Relais IA V4 — Lot A : instrumentation du tunnel de conversion.
-- Additive uniquement : aucune table, donnée ou fonction existante n'est supprimée ni modifiée de façon destructive.

-- 1. Événements du tunnel, écrits uniquement par les fonctions serveur (service_role).
create table if not exists public.funnel_events (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  chat_id bigint references public.chats(id) on delete cascade,
  kind text not null check (kind in (
    'intent',            -- intention détectée sur un lot de messages entrant
    'offer_presented',   -- offre (lien + prix) réellement envoyée
    'offer_skipped',     -- demande commerciale sans offre (raison dans detail)
    'link_click',        -- ouverture d'un lien suivi
    'declined',          -- refus explicite
    'stop_request',      -- demande d'arrêt des messages
    'payment_problem', 'purchase_claimed', 'complaint',
    'quality_fix',       -- réponse IA corrigée/bloquée par le contrôle qualité
    'ai_failure',        -- échec fournisseur IA (catégorie dans detail)
    'ai_outage_alert'    -- alerte envoyée au propriétaire
  )),
  intent text,
  confidence numeric(3,2),
  link_id bigint references public.links(id) on delete set null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists funnel_events_user_kind on public.funnel_events(user_id, kind, created_at desc);
create index if not exists funnel_events_chat on public.funnel_events(chat_id, created_at desc);
alter table public.funnel_events enable row level security;
revoke all on table public.funnel_events from anon, authenticated;
grant select on table public.funnel_events to authenticated;
drop policy if exists funnel_events_read on public.funnel_events;
create policy funnel_events_read on public.funnel_events for select to authenticated using (user_id = auth.uid());

-- 2. Liens suivis : chaque offre envoyée reçoit un code unique qui redirige vers Dropp.fans.
create table if not exists public.tracked_links (
  code text primary key check (code ~ '^[A-Za-z0-9_-]{10,32}$'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  chat_id bigint references public.chats(id) on delete cascade,
  link_id bigint references public.links(id) on delete set null,
  target_url text not null check (target_url ~ '^https://([a-z0-9-]+\.)*dropp\.fans(/|$)'),
  clicks integer not null default 0,
  first_click_at timestamptz,
  last_click_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists tracked_links_user on public.tracked_links(user_id, created_at desc);
alter table public.tracked_links enable row level security;
revoke all on table public.tracked_links from anon, authenticated;
grant select on table public.tracked_links to authenticated;
drop policy if exists tracked_links_read on public.tracked_links;
create policy tracked_links_read on public.tracked_links for select to authenticated using (user_id = auth.uid());

-- Compte un clic de façon atomique (appelé par la fonction publique « go »).
create or replace function public.track_link_click(p_code text)
returns text language plpgsql security definer set search_path = public as $$
declare t public.tracked_links; prev timestamptz;
begin
  select last_click_at into prev from public.tracked_links where code = p_code for update;
  update public.tracked_links set clicks = clicks + 1,
         first_click_at = coalesce(first_click_at, now()), last_click_at = now()
   where code = p_code returning * into t;
  if t.code is null then return null; end if;
  -- Un événement au plus par lien et par heure : les aperçus de lien et rechargements ne gonflent pas les chiffres.
  if prev is null or now() - prev > interval '1 hour' then
    insert into public.funnel_events(user_id, chat_id, kind, link_id, detail)
    values (t.user_id, t.chat_id, 'link_click', t.link_id, jsonb_build_object('code', t.code, 'clicks', t.clicks));
  end if;
  return t.target_url;
end $$;
revoke all on function public.track_link_click(text) from public, anon, authenticated;
grant execute on function public.track_link_click(text) to service_role;

-- 3. Réglages V4 (modifiables par le propriétaire via RLS existante sur bot_settings).
alter table public.bot_settings add column if not exists offer_on_request boolean not null default true;
alter table public.bot_settings add column if not exists track_offer_clicks boolean not null default true;
alter table public.bot_settings add column if not exists quality_max_emojis integer not null default 1 check (quality_max_emojis between 0 and 5);
alter table public.bot_settings add column if not exists offer_transparency_line text
  default 'Petite précision : je suis une créatrice virtuelle et je me fais aider par une IA pour répondre.'
  check (offer_transparency_line is null or length(offer_transparency_line) <= 300);

-- 4. Tableau de bord du tunnel : uniquement des données réellement enregistrées.
--    Les chiffres antérieurs à la V4 proviennent des tables existantes et sont marqués « legacy ».
create or replace function public.get_conversion_funnel(p_from timestamptz, p_to timestamptz)
returns jsonb language plpgsql stable security definer set search_path = public as $$
-- security definer : chaque sous-requête est filtrée sur auth.uid().
declare uid uuid := auth.uid(); r jsonb;
begin
  if uid is null then raise exception 'not authenticated'; end if;
  with
  ch as (select id, created_at from public.chats where user_id = uid),
  rcv as (select distinct chat_id from public.events where user_id = uid and kind = 'received' and created_at between p_from and p_to),
  fe as (select * from public.funnel_events where user_id = uid and created_at between p_from and p_to),
  pca as (select * from public.preview_campaign_actions where user_id = uid and coalesce(sent_at, created_at) between p_from and p_to and state = 'sent'),
  pay as (select chat_id, amount, currency from public.payments where user_id = uid and status = 'confirmed' and confirmed_at between p_from and p_to),
  man as (select chat_id, amount_cents from public.crm_manual_sales where user_id = uid and created_at between p_from and p_to),
  rep as (select status, error from public.replies where user_id = uid and created_at between p_from and p_to),
  buyers as (select chat_id from pay union select chat_id from man)
  select jsonb_build_object(
    'new_contacts', (select count(*) from ch where created_at between p_from and p_to),
    'active_chats', (select count(*) from rcv),
    'content_requests', (select count(distinct chat_id) from fe where kind = 'intent' and intent in ('photo_request','video_request','exclusive_question','price_question','purchase_intent')),
    'commercial_requests', (select count(distinct chat_id) from fe where kind = 'intent' and intent in ('exclusive_question','price_question','purchase_intent')),
    'offers_presented', (select count(*) from fe where kind = 'offer_presented'),
    'offers_presented_legacy', (select count(*) from pca where action like 'offer%'),
    'previews_sent_legacy', (select count(*) from pca where action = 'preview'),
    'offers_skipped', (select coalesce(jsonb_object_agg(reason, n), '{}'::jsonb) from (select detail->>'reason' reason, count(*) n from fe where kind = 'offer_skipped' group by 1) x),
    'links_generated', (select count(*) from public.tracked_links where user_id = uid and created_at between p_from and p_to),
    'link_clicks', (select count(*) from fe where kind = 'link_click'),
    'chats_clicked', (select count(distinct chat_id) from fe where kind = 'link_click'),
    'declined', (select count(distinct chat_id) from fe where kind = 'declined'),
    'payment_problems', (select count(*) from fe where kind = 'payment_problem'),
    'purchase_claims', (select count(*) from fe where kind = 'purchase_claimed'),
    'payments_confirmed', (select count(*) from pay) + (select count(*) from man),
    'revenue_eur_cents', coalesce((select sum(round(amount * 100)) from pay where currency = 'EUR'), 0) + coalesce((select sum(amount_cents) from man), 0),
    'paying_contacts', (select count(distinct chat_id) from buyers),
    'repeat_buyers', (select count(*) from (select chat_id from (select chat_id from pay union all select chat_id from man) b group by 1 having count(*) > 1) x),
    'ai_replies_sent', (select count(*) from rep where status = 'sent'),
    'ai_replies_failed', (select count(*) from rep where status = 'failed'),
    'ai_failed_no_credit', (select count(*) from rep where status = 'failed' and error ~* '(\m402\M|no credit|credits remaining)'),
    'quality_fixes', (select count(*) from fe where kind = 'quality_fix'),
    'ai_tokens', (select coalesce(sum(coalesce(tokens_in,0) + coalesce(tokens_out,0)), 0) from public.ai_usage where user_id = uid and created_at between p_from and p_to),
    'ai_cost_usd', (select sum(estimated_usd) from public.ai_usage where user_id = uid and created_at between p_from and p_to),
    'intents', (select coalesce(jsonb_object_agg(intent, n), '{}'::jsonb) from (select intent, count(*) n from fe where kind = 'intent' group by 1) x),
    'v4_tracking_since', (select min(created_at) from public.funnel_events where user_id = uid)
  ) into r;
  return r;
end $$;
revoke all on function public.get_conversion_funnel(timestamptz, timestamptz) from public, anon;
grant execute on function public.get_conversion_funnel(timestamptz, timestamptz) to authenticated;
