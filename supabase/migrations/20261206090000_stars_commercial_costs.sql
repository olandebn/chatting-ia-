-- Relais IA V4 — Telegram Stars, respect des refus commerciaux, statuts clients, coûts IA.
-- Migration additive : aucune donnée client supprimée ni modifiée hors des nouvelles colonnes.

-- ---------- 1. Statuts clients ----------
alter table public.chats
  add column if not exists contact_status text not null default 'ACTIVE',
  add column if not exists commercial_optout boolean not null default false,
  add column if not exists commercial_optout_at timestamptz,
  add column if not exists commercial_optout_reason text,
  add column if not exists do_not_contact boolean not null default false,
  add column if not exists do_not_contact_at timestamptz,
  add column if not exists status_updated_at timestamptz;

do $$ begin
  alter table public.chats add constraint chats_contact_status_check check (contact_status in
    ('ACTIVE','INTERESTED','OFFER_SENT','OFFER_DECLINED','COMMERCIAL_OPTOUT','CUSTOMER','DO_NOT_CONTACT'));
exception when duplicate_object then null; end $$;

create index if not exists chats_user_status on public.chats(user_id, contact_status);

create table if not exists public.contact_status_events (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  chat_id bigint not null references public.chats(id) on delete cascade,
  from_status text,
  to_status text not null,
  reason text check (reason is null or length(reason) <= 300),
  source text not null check (source in ('ai','owner','system','payment')),
  created_at timestamptz not null default now()
);
create index if not exists contact_status_events_chat on public.contact_status_events(chat_id, created_at desc);

-- ---------- 2. Offres en Telegram Stars ----------
create table if not exists public.star_offers (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (length(title) between 1 and 32),
  description text not null check (length(description) between 1 and 255),
  star_count integer not null check (star_count between 1 and 10000),
  delivery text not null default 'paid_media' check (delivery in ('paid_media','invoice_link')),
  active boolean not null default true,
  adult_only boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists star_offers_user on public.star_offers(user_id, active);

create table if not exists public.star_offer_media (
  offer_id bigint not null references public.star_offers(id) on delete cascade,
  media_id bigint not null references public.media_items(id) on delete cascade,
  position integer not null default 0,
  primary key (offer_id, media_id)
);

-- ---------- 3. Refus ----------
create table if not exists public.offer_declines (
  id bigserial primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  chat_id bigint not null references public.chats(id) on delete cascade,
  offer_id bigint references public.star_offers(id) on delete set null,
  scope text not null check (scope in ('offer','commercial','all')),
  kind text not null check (length(kind) <= 40),
  created_at timestamptz not null default now()
);
create index if not exists offer_declines_chat on public.offer_declines(chat_id, created_at desc);

-- ---------- 4. Commandes et paiements Stars ----------
create table if not exists public.star_orders (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  chat_id bigint not null references public.chats(id) on delete cascade,
  offer_id bigint references public.star_offers(id) on delete set null,
  payload text not null unique check (length(payload) between 8 and 128),
  delivery text not null check (delivery in ('paid_media','invoice_link')),
  star_count integer not null check (star_count > 0),
  status text not null default 'offered' check (status in ('offered','paid','delivered','delivery_failed','refunded','cancelled')),
  tg_message_id bigint,
  invoice_link text,
  telegram_payment_charge_id text unique,
  payer_tg_id bigint,
  error text check (error is null or length(error) <= 300),
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  delivered_at timestamptz,
  refunded_at timestamptz
);
-- Une seule offre ouverte par contact et par offre : jamais de double commande.
create unique index if not exists star_orders_one_open on public.star_orders(chat_id, offer_id) where status = 'offered';
create index if not exists star_orders_user on public.star_orders(user_id, created_at desc);

create table if not exists public.star_payment_events (
  id bigserial primary key,
  user_id uuid references public.profiles(id) on delete cascade,
  order_id uuid references public.star_orders(id) on delete set null,
  update_id bigint,
  kind text not null check (kind in ('pre_checkout_ok','pre_checkout_rejected','successful_payment','purchased_paid_media','refunded_payment','refund_requested','refund_failed','duplicate_ignored','unknown_payload')),
  telegram_payment_charge_id text,
  star_count integer,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
-- Un même paiement Telegram n'est enregistré qu'une fois par type d'événement.
create unique index if not exists star_payment_events_once on public.star_payment_events(kind, telegram_payment_charge_id) where telegram_payment_charge_id is not null;

-- ---------- 5. Coûts IA, budget, disjoncteur ----------
alter table public.ai_usage
  add column if not exists reply_id bigint,
  add column if not exists outcome text not null default 'ok',
  add column if not exists error_category text;
create index if not exists ai_usage_user_day on public.ai_usage(user_id, created_at desc);

create table if not exists public.ai_provider_state (
  provider text primary key,
  open_until timestamptz,
  consecutive_failures integer not null default 0,
  last_category text,
  updated_at timestamptz not null default now()
);

alter table public.bot_settings
  add column if not exists stars_enabled boolean not null default false,
  add column if not exists stars_terms_text text,
  add column if not exists stars_support_text text,
  add column if not exists ai_daily_budget_usd numeric,
  add column if not exists ai_daily_max_calls integer,
  add column if not exists ai_price_per_mtok text check (ai_price_per_mtok is null or ai_price_per_mtok ~ '^\s*\d+(\.\d+)?\s*/\s*\d+(\.\d+)?\s*$');

-- Nouveaux événements mesurés.
alter table public.funnel_events drop constraint if exists funnel_events_kind_check;
alter table public.funnel_events add constraint funnel_events_kind_check check (kind in (
  'intent','offer_presented','offer_skipped','link_click','declined','stop_request','payment_problem','purchase_claimed','complaint',
  'quality_fix','ai_failure','ai_outage_alert','claim_blocked','handoff','media_sent','ai_fallback_used',
  'commercial_optout','do_not_contact','followup_avoided','ai_call_avoided','stars_offer_presented','stars_paid','stars_delivered',
  'stars_refunded','ai_budget_reached','status_change'));

alter table public.conversation_actions drop constraint if exists conversation_actions_action_check;
alter table public.conversation_actions add constraint conversation_actions_action_check check (action in (
  'SEND_FREE_PHOTO','SEND_FREE_VIDEO','SEND_PAID_MEDIA','PRESENT_OFFER','CREATE_PAYMENT_LINK','CHECK_PAYMENT_STATUS','SEND_TEXT','HANDOFF_TO_HUMAN',
  'PRESENT_STARS_OFFER','DELIVER_STARS_ORDER','RECORD_REFUSAL'));

-- ---------- 6. Sécurité ----------
alter table public.contact_status_events enable row level security;
alter table public.star_offers enable row level security;
alter table public.star_offer_media enable row level security;
alter table public.offer_declines enable row level security;
alter table public.star_orders enable row level security;
alter table public.star_payment_events enable row level security;
alter table public.ai_provider_state enable row level security;
revoke all on public.ai_provider_state from anon, authenticated;
revoke all on public.star_payment_events from anon, authenticated;

drop policy if exists own_read on public.contact_status_events;
create policy own_read on public.contact_status_events for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists own_all on public.star_offers;
create policy own_all on public.star_offers for all to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists own_all on public.star_offer_media;
create policy own_all on public.star_offer_media for all to authenticated
  using (exists (select 1 from public.star_offers o where o.id = offer_id and o.user_id = (select auth.uid())))
  with check (exists (select 1 from public.star_offers o where o.id = offer_id and o.user_id = (select auth.uid()))
          and exists (select 1 from public.media_items m where m.id = media_id and m.user_id = (select auth.uid())));
drop policy if exists own_read on public.offer_declines;
create policy own_read on public.offer_declines for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists own_read on public.star_orders;
create policy own_read on public.star_orders for select to authenticated using (user_id = (select auth.uid()));
revoke insert, update, delete on public.star_orders, public.offer_declines, public.contact_status_events from anon, authenticated;

-- Le propriétaire peut couper / rétablir les sollicitations commerciales d'un contact (et rien d'autre).
create or replace function public.set_commercial_optout(p_chat bigint, p_optout boolean)
returns text language plpgsql security definer set search_path = public as $$
declare v_old text; v_new text; v_uid uuid := auth.uid();
begin
  select contact_status into v_old from public.chats where id = p_chat and user_id = v_uid for update;
  if not found then raise exception 'Discussion introuvable'; end if;
  if p_optout then
    v_new := case when v_old = 'DO_NOT_CONTACT' then v_old else 'COMMERCIAL_OPTOUT' end;
    update public.chats set commercial_optout = true, commercial_optout_at = now(), commercial_optout_reason = 'Désactivé manuellement',
      contact_status = v_new, status_updated_at = now() where id = p_chat;
  else
    v_new := case when v_old in ('COMMERCIAL_OPTOUT','OFFER_DECLINED') then 'ACTIVE' else v_old end;
    update public.chats set commercial_optout = false, commercial_optout_at = null, commercial_optout_reason = null,
      contact_status = v_new, status_updated_at = now() where id = p_chat;
  end if;
  insert into public.contact_status_events(user_id, chat_id, from_status, to_status, reason, source)
    values (v_uid, p_chat, v_old, v_new, case when p_optout then 'Sollicitations coupées par le propriétaire' else 'Sollicitations rétablies par le propriétaire' end, 'owner');
  return v_new;
end $$;
revoke all on function public.set_commercial_optout(bigint, boolean) from public, anon;
grant execute on function public.set_commercial_optout(bigint, boolean) to authenticated;

-- Tableau de bord commercial (données du propriétaire connecté uniquement).
create or replace function public.commercial_dashboard(p_days integer default 30)
returns jsonb language sql stable security definer set search_path = public as $$
  with me as (select auth.uid() as uid), since as (select now() - make_interval(days => greatest(1, least(p_days, 365))) as t),
  ai as (
    select count(*) filter (where outcome = 'ok') calls, count(distinct chat_id) filter (where outcome = 'ok') chats,
      coalesce(sum(tokens_in), 0) tin, coalesce(sum(tokens_out), 0) tout, sum(estimated_usd) usd,
      count(*) filter (where estimated_usd is null and outcome = 'ok') unpriced
    from public.ai_usage, me, since where user_id = me.uid and created_at >= since.t
  ),
  st as (
    select count(*) filter (where status in ('paid','delivered','delivery_failed')) purchases,
      coalesce(sum(star_count) filter (where status in ('paid','delivered','delivery_failed')), 0) stars,
      count(*) filter (where status = 'refunded') refunds,
      count(*) offers
    from public.star_orders, me, since where user_id = me.uid and created_at >= since.t
  ),
  fe as (
    select count(*) filter (where kind = 'followup_avoided') followups_avoided,
      count(*) filter (where kind = 'ai_call_avoided') ai_calls_avoided,
      count(*) filter (where kind in ('offer_presented','stars_offer_presented')) offers_presented,
      count(*) filter (where kind = 'declined') declines
    from public.funnel_events, me, since where user_id = me.uid and created_at >= since.t
  ),
  cs as (
    select jsonb_object_agg(contact_status, n) by_status from (
      select contact_status, count(*) n from public.chats, me where user_id = me.uid group by contact_status) x
  ),
  act as (
    select count(distinct m.chat_id) active7 from public.messages m, me
    where m.user_id = me.uid and m.role = 'contact' and m.created_at >= now() - interval '7 days'
  )
  select jsonb_build_object(
    'days', p_days, 'by_status', coalesce(cs.by_status, '{}'::jsonb), 'active_contacts_7d', act.active7,
    'offers_presented', fe.offers_presented, 'declines', fe.declines,
    'stars_purchases', st.purchases, 'stars_revenue', st.stars, 'stars_refunds', st.refunds,
    'followups_avoided', fe.followups_avoided, 'ai_calls_avoided', fe.ai_calls_avoided,
    'ai_calls', ai.calls, 'ai_chats', ai.chats, 'tokens_in', ai.tin, 'tokens_out', ai.tout,
    'ai_cost_usd', ai.usd, 'ai_unpriced_calls', ai.unpriced,
    'cost_per_conversation_usd', case when ai.chats > 0 and ai.usd is not null then round(ai.usd / ai.chats, 4) end,
    'cost_per_purchase_usd', case when st.purchases > 0 and ai.usd is not null then round(ai.usd / st.purchases, 4) end)
  from ai, st, fe, cs, act;
$$;
revoke all on function public.commercial_dashboard(integer) from public, anon;
grant execute on function public.commercial_dashboard(integer) to authenticated;

-- ---------- 7. Reprise de l'existant (statuts) ----------
update public.chats c set contact_status = 'DO_NOT_CONTACT', do_not_contact = true, do_not_contact_at = coalesce(c.do_not_contact_at, now()),
  commercial_optout = true, commercial_optout_at = coalesce(c.commercial_optout_at, now()), commercial_optout_reason = 'Demande d''arrêt (historique)', status_updated_at = now()
where c.contact_status = 'ACTIVE' and exists (select 1 from public.funnel_events f where f.chat_id = c.id and f.kind = 'stop_request');
update public.chats c set contact_status = 'CUSTOMER', status_updated_at = now()
where c.contact_status = 'ACTIVE' and (exists (select 1 from public.payments p where p.chat_id = c.id and p.status = 'confirmed')
  or exists (select 1 from public.crm_manual_sales s where s.chat_id = c.id));
update public.chats c set contact_status = 'OFFER_DECLINED', status_updated_at = now()
where c.contact_status = 'ACTIVE' and exists (select 1 from public.preview_automation_state p where p.chat_id = c.id and p.stage = 'declined');
update public.chats c set contact_status = 'OFFER_SENT', status_updated_at = now()
where c.contact_status = 'ACTIVE' and exists (select 1 from public.preview_automation_state p where p.chat_id = c.id and p.stage = 'offer_sent');
