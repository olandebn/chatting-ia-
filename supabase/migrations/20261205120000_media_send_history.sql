-- Relais IA V4 — historique des envois de médias, base de la règle anti-répétition stricte.
-- Règles garanties aussi par la base :
--   • une photo gratuite n'est jamais enregistrée deux fois comme « envoyée » au même contact ;
--   • au plus une photo gratuite « envoyée » par contact et par jour (jour calendaire de Paris).
-- Seuls les envois confirmés par Telegram ont delivery_status = 'sent'. Les échecs sont journalisés sans compter.
create table if not exists public.media_send_history (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  contact_id bigint not null references public.chats(id) on delete cascade,
  media_id bigint references public.media_items(id) on delete set null,
  media_ref text not null check (length(media_ref) between 3 and 300),
  kind text not null check (kind in ('free_preview','paid_preview','paid_media')),
  delivery_status text not null check (delivery_status in ('sent','failed','unconfirmed')),
  telegram_message_id bigint,
  error text check (error is null or length(error) <= 300),
  operation_id text,
  sent_at timestamptz not null default now(),
  sent_day date not null default ((now() at time zone 'Europe/Paris')::date)
);
create index if not exists media_send_history_contact on public.media_send_history(contact_id, sent_at desc);
create index if not exists media_send_history_media on public.media_send_history(media_id) where delivery_status = 'sent';
-- Jamais la même photo gratuite deux fois au même contact.
create unique index if not exists media_send_history_no_repeat
  on public.media_send_history(contact_id, media_ref) where kind = 'free_preview' and delivery_status = 'sent';
-- Une seule photo gratuite par contact et par jour.
create unique index if not exists media_send_history_one_per_day
  on public.media_send_history(contact_id, sent_day) where kind = 'free_preview' and delivery_status = 'sent';

alter table public.media_send_history enable row level security;
revoke all on table public.media_send_history from anon, authenticated;
grant select on table public.media_send_history to authenticated;
drop policy if exists media_send_history_read on public.media_send_history;
create policy media_send_history_read on public.media_send_history for select to authenticated using (user_id = auth.uid());

-- Reprise de l'existant : aperçus déjà envoyés par l'ancien parcours (1 par contact au plus)
-- et médias gratuits envoyés par la V4, pour qu'ils ne soient jamais renvoyés.
insert into public.media_send_history (user_id, contact_id, media_id, media_ref, kind, delivery_status, telegram_message_id, sent_at, sent_day)
select distinct on (pca.chat_id) pca.user_id, pca.chat_id, mi.id, pcs.preview_image_path, 'free_preview', 'sent', pca.telegram_message_id,
       coalesce(pca.sent_at, pca.created_at), (coalesce(pca.sent_at, pca.created_at) at time zone 'Europe/Paris')::date
from public.preview_campaign_actions pca
join public.preview_campaign_settings pcs on pcs.user_id = pca.user_id and pcs.preview_image_path is not null
left join public.media_items mi on mi.user_id = pca.user_id and mi.storage_path = pcs.preview_image_path
where pca.action = 'preview' and pca.state = 'sent' and length(pcs.preview_image_path) between 3 and 300
  and not exists (select 1 from public.media_send_history h where h.contact_id = pca.chat_id and h.media_ref = pcs.preview_image_path and h.delivery_status = 'sent')
order by pca.chat_id, coalesce(pca.sent_at, pca.created_at);

insert into public.media_send_history (user_id, contact_id, media_id, media_ref, kind, delivery_status, telegram_message_id, operation_id, sent_at, sent_day)
select distinct on (ca.chat_id, ca.media_ref) ca.user_id, ca.chat_id, mi.id, ca.media_ref,
       case when ca.action = 'SEND_PAID_MEDIA' then 'paid_media' else 'free_preview' end, 'sent', ca.telegram_message_id, ca.operation_id,
       ca.created_at, (ca.created_at at time zone 'Europe/Paris')::date
from public.conversation_actions ca
left join public.media_items mi on mi.user_id = ca.user_id and mi.storage_path = ca.media_ref
where ca.action in ('SEND_FREE_PHOTO','SEND_PAID_MEDIA') and ca.status = 'executed' and ca.media_ref is not null and ca.chat_id is not null
  and not exists (select 1 from public.media_send_history h where h.contact_id = ca.chat_id and h.media_ref = ca.media_ref and h.delivery_status = 'sent')
order by ca.chat_id, ca.media_ref, ca.created_at
on conflict do nothing;
