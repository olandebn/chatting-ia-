-- Relais IA V4 — actions typées, médias gratuits par contact, intervention humaine, anti-rebond.
-- Additive : aucune table ni donnée existante n'est supprimée. Le parcours d'aperçu historique
-- (preview_campaign_actions et son index « une seule preview ») reste en place, sans être réutilisé.

-- 1. Journal des actions (proposées, exécutées, refusées, échouées) avec identifiant d'opération unique.
create table if not exists public.conversation_actions (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  chat_id bigint references public.chats(id) on delete cascade,
  reply_id bigint references public.replies(id) on delete set null,
  operation_id text unique check (operation_id is null or length(operation_id) <= 200),
  action text not null check (action in ('SEND_FREE_PHOTO','SEND_FREE_VIDEO','SEND_PAID_MEDIA','PRESENT_OFFER',
                                          'CREATE_PAYMENT_LINK','CHECK_PAYMENT_STATUS','SEND_TEXT','HANDOFF_TO_HUMAN')),
  status text not null check (status in ('reserved','proposed','executed','refused','failed','unconfirmed','skipped')),
  context text,
  intent text,
  media_ref text,
  telegram_message_id bigint,
  error text check (error is null or length(error) <= 500),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists conversation_actions_chat on public.conversation_actions(chat_id, created_at desc);
create index if not exists conversation_actions_user on public.conversation_actions(user_id, created_at desc);
create index if not exists conversation_actions_media on public.conversation_actions(chat_id, media_ref) where media_ref is not null;
alter table public.conversation_actions enable row level security;
revoke all on table public.conversation_actions from anon, authenticated;
grant select on table public.conversation_actions to authenticated;
drop policy if exists conversation_actions_read on public.conversation_actions;
create policy conversation_actions_read on public.conversation_actions for select to authenticated using (user_id = auth.uid());

-- 2. Catalogue de médias (gratuits / payants) choisis explicitement par le propriétaire.
--    Fichiers stockés dans le bucket privé relais-preview-media (jamais le coffre-fort privé).
create table if not exists public.media_items (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  bucket text not null default 'relais-preview-media' check (bucket = 'relais-preview-media'),
  storage_path text not null check (length(storage_path) between 3 and 300 and storage_path ~ '^[A-Za-z0-9_./-]+$' and storage_path !~ '\.\.'),
  kind text not null default 'photo' check (kind in ('photo','video')),
  tier text not null default 'free' check (tier in ('free','paid')),
  caption text check (caption is null or length(caption) <= 300),
  link_id bigint references public.links(id) on delete set null,
  active boolean not null default true,
  position integer not null default 0,
  created_at timestamptz not null default now(),
  unique (user_id, storage_path)
);
alter table public.media_items enable row level security;
revoke all on table public.media_items from anon, authenticated;
grant select, delete on table public.media_items to authenticated;
grant update (caption, tier, link_id, active, position) on table public.media_items to authenticated;
drop policy if exists media_items_read on public.media_items;
create policy media_items_read on public.media_items for select to authenticated using (user_id = auth.uid());
drop policy if exists media_items_update on public.media_items;
create policy media_items_update on public.media_items for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists media_items_delete on public.media_items;
create policy media_items_delete on public.media_items for delete to authenticated using (user_id = auth.uid());

-- L'aperçu déjà configuré par le propriétaire devient le premier média gratuit du catalogue.
insert into public.media_items (user_id, storage_path, kind, tier, caption, position)
select user_id, preview_image_path, 'photo', 'free', left(preview_caption, 300), 0
from public.preview_campaign_settings
where preview_image_path is not null and length(preview_image_path) between 3 and 300 and preview_image_path ~ '^[A-Za-z0-9_./-]+$'
on conflict (user_id, storage_path) do nothing;

-- 3. Intervention humaine : l'IA se tait sur cette discussion jusqu'à ce que le propriétaire la rende.
alter table public.chats add column if not exists handoff_open boolean not null default false;
alter table public.chats add column if not exists handoff_reason text check (handoff_reason is null or length(handoff_reason) <= 300);
alter table public.chats add column if not exists handoff_at timestamptz;
grant update (handoff_open) on table public.chats to authenticated;

-- 4. Réglages : anti-rebond (secondes) et nombre de médias gratuits avant de pouvoir proposer un pack.
alter table public.bot_settings add column if not exists debounce_seconds integer not null default 4 check (debounce_seconds between 1 and 30);
alter table public.bot_settings add column if not exists free_media_max integer not null default 2 check (free_media_max between 0 and 10);
grant select (debounce_seconds, free_media_max), update (debounce_seconds, free_media_max) on table public.bot_settings to authenticated;

-- 5. Programmation atomique d'une réponse : une seule réponse ouverte par discussion (index replies_one_open),
--    chaque nouveau message repousse l'échéance tant que la génération n'a pas commencé.
create or replace function public.schedule_reply(p_user uuid, p_chat bigint, p_due timestamptz)
returns bigint language plpgsql security definer set search_path = public as $$
declare v_id bigint;
begin
  insert into public.replies(user_id, chat_id, due_at) values (p_user, p_chat, p_due)
  on conflict (chat_id) where (status = any (array['scheduled'::text, 'generating'::text]))
  do update set due_at = greatest(public.replies.due_at, excluded.due_at)
    where public.replies.status = 'scheduled'
  returning id into v_id;
  return v_id; -- null : une génération est en cours, le worker reprendra les nouveaux messages
end $$;
revoke all on function public.schedule_reply(uuid, bigint, timestamptz) from public, anon, authenticated;
grant execute on function public.schedule_reply(uuid, bigint, timestamptz) to service_role;

-- 6. Nouveaux événements du tunnel.
alter table public.funnel_events drop constraint if exists funnel_events_kind_check;
alter table public.funnel_events add constraint funnel_events_kind_check check (kind in (
  'intent','offer_presented','offer_skipped','link_click','declined','stop_request',
  'payment_problem','purchase_claimed','complaint','quality_fix','ai_failure','ai_outage_alert',
  'claim_blocked','handoff','media_sent','ai_fallback_used'));
