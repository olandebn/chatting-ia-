-- Test de la migration 20261212090000 (budget IA par contact) : migration + vérifications dans une transaction
-- qui se termine toujours par une exception puis un rollback. Rien n'est conservé. Résultat : message « RESULT {...} ».
begin;

alter table public.chats
  add column if not exists ai_budget_reset_at timestamptz;
comment on column public.chats.ai_budget_reset_at is
  'Début du budget IA par contact : seuls les appels IA postérieurs comptent (posé quand le propriétaire réactive un contact « À examiner »).';

alter table public.chats drop constraint if exists chats_ai_suspended_source_check;
alter table public.chats add constraint chats_ai_suspended_source_check
  check (ai_suspended_source is null or ai_suspended_source in ('auto_refusal', 'owner', 'budget'));

alter table public.bot_settings
  add column if not exists contact_budget_mode text not null default 'simulate',
  add column if not exists contact_max_calls integer default 15,
  add column if not exists contact_max_usd numeric(10,4) default 0.03,
  add column if not exists contact_interest_factor numeric(4,2) not null default 2,
  add column if not exists soft_offer_enabled boolean not null default false,
  add column if not exists soft_offer_after_messages integer not null default 6;

alter table public.bot_settings drop constraint if exists bot_settings_contact_budget_mode_check;
alter table public.bot_settings add constraint bot_settings_contact_budget_mode_check
  check (contact_budget_mode in ('off', 'simulate', 'on'));
alter table public.bot_settings drop constraint if exists bot_settings_contact_budget_values_check;
alter table public.bot_settings add constraint bot_settings_contact_budget_values_check
  check ((contact_max_calls is null or contact_max_calls between 1 and 10000)
     and (contact_max_usd is null or contact_max_usd between 0.0001 and 100)
     and contact_interest_factor between 1 and 10
     and soft_offer_after_messages between 2 and 100);

create index if not exists ai_usage_chat_created_idx on public.ai_usage (chat_id, created_at) where chat_id is not null;
create index if not exists chats_ai_budget_idx on public.chats (user_id) where ai_suspended and ai_suspended_source = 'budget';
do $t$
declare v_chat bigint; v_out jsonb := '{}'::jsonb; v_row record;
begin
  select id into v_chat from public.chats where not ai_suspended order by id limit 1;
  update public.chats set ai_suspended = true, ai_suspended_source = 'budget', ai_suspended_at = now(), ai_suspended_reason = 'test' where id = v_chat;
  select ai_suspended_source, contact_status into v_row from public.chats where id = v_chat;
  v_out := v_out || jsonb_build_object('budget_source_ok', v_row.ai_suspended_source, 'status_unchanged', v_row.contact_status);
  select contact_budget_mode, contact_max_calls, contact_max_usd, soft_offer_enabled, soft_offer_after_messages into v_row from public.bot_settings limit 1;
  v_out := v_out || jsonb_build_object('defaults', to_jsonb(v_row));
  begin update public.bot_settings set contact_budget_mode = 'maybe'; v_out := v_out || '{"bad_mode_rejected":false}';
  exception when check_violation then v_out := v_out || '{"bad_mode_rejected":true}'; end;
  begin update public.chats set ai_suspended_source = 'contact' where id = v_chat; v_out := v_out || '{"bad_source_rejected":false}';
  exception when check_violation then v_out := v_out || '{"bad_source_rejected":true}'; end;
  v_out := v_out || jsonb_build_object('browser_can_update_budget', has_column_privilege('authenticated', 'public.bot_settings', 'contact_budget_mode', 'UPDATE'),
    'existing_not_paid_untouched', (select count(*) from public.chats where contact_status = 'NOT_PAID' and ai_suspended_source = 'auto_refusal'));
  raise exception 'RESULT %', v_out;
end $t$;
rollback;
