-- Test de la migration 20261209090000 (« Pas payé ») : migration + vérifications dans une transaction
-- qui se termine toujours par une exception puis un rollback. Rien n'est conservé en base.
-- Le résultat est lu dans le message « RESULT {...} » de l'exception.
begin;
-- Relais IA V6 — catégorie « Pas payé » et suspension de l'IA après un refus commercial explicite.
-- Migration additive. Aucune politique RLS modifiée : les nouvelles colonnes ne sont pas modifiables
-- depuis le navigateur (droits UPDATE par colonne inchangés) ; seules les fonctions serveur les écrivent.
--
-- Deux notions volontairement séparées :
--   * catégorie commerciale : chats.contact_status = 'NOT_PAID' (motif et date : commercial_optout_reason,
--     status_updated_at, historique dans contact_status_events) ;
--   * contrôle de l'IA : chats.ai_suspended (+ date, motif, origine). Seul le propriétaire le lève.
-- Changer la catégorie ne réactive jamais l'IA ; un paiement confirmé non plus.

alter table public.chats
  add column if not exists ai_suspended boolean not null default false,
  add column if not exists ai_suspended_at timestamptz,
  add column if not exists ai_suspended_reason text,
  add column if not exists ai_suspended_source text,
  add column if not exists resume_requested_at timestamptz;

alter table public.chats drop constraint if exists chats_ai_suspended_reason_check;
alter table public.chats add constraint chats_ai_suspended_reason_check
  check (ai_suspended_reason is null or length(ai_suspended_reason) <= 300);
alter table public.chats drop constraint if exists chats_ai_suspended_source_check;
alter table public.chats add constraint chats_ai_suspended_source_check
  check (ai_suspended_source is null or ai_suspended_source in ('auto_refusal', 'owner'));

alter table public.chats drop constraint if exists chats_contact_status_check;
alter table public.chats add constraint chats_contact_status_check
  check (contact_status = any (array['ACTIVE', 'INTERESTED', 'OFFER_SENT', 'OFFER_DECLINED', 'COMMERCIAL_OPTOUT', 'CUSTOMER', 'DO_NOT_CONTACT', 'NOT_PAID']));

create index if not exists chats_not_paid_idx on public.chats (user_id, status_updated_at desc) where contact_status = 'NOT_PAID';
create index if not exists chats_ai_suspended_idx on public.chats (user_id) where ai_suspended;

-- Suspension atomique (verrou sur la ligne du contact) : statut, contrôle IA, annulation de toute réponse
-- en file (programmée, en cours de génération ou brouillon) et journal, dans une seule transaction.
-- p_keep_reply : la réponse en cours de traitement, que le worker clôt lui-même.
create or replace function public.suspend_ai_not_paid(p_chat bigint, p_kind text, p_reason text, p_keep_reply bigint default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_user uuid; v_from text; v_to text; v_cancelled int;
begin
  select user_id, contact_status into v_user, v_from from public.chats where id = p_chat for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'chat introuvable'); end if;
  -- Une demande de ne plus être contacté reste prioritaire sur la catégorie commerciale.
  v_to := case when v_from = 'DO_NOT_CONTACT' then v_from else 'NOT_PAID' end;
  update public.chats set
    ai_suspended = true,
    ai_suspended_at = case when ai_suspended then ai_suspended_at else now() end,
    ai_suspended_reason = left(p_reason, 300),
    ai_suspended_source = 'auto_refusal',
    resume_requested_at = null,
    contact_status = v_to,
    status_updated_at = now(),
    commercial_optout = true,
    commercial_optout_at = coalesce(commercial_optout_at, now()),
    commercial_optout_reason = left(p_reason, 200)
  where id = p_chat;
  with c as (
    update public.replies set status = 'cancelled', error = 'IA suspendue (Pas payé) : réponse annulée'
    where chat_id = p_chat and status in ('scheduled', 'generating', 'draft')
      and (p_keep_reply is null or id <> p_keep_reply)
    returning 1
  ) select count(*) into v_cancelled from c;
  insert into public.contact_status_events (user_id, chat_id, from_status, to_status, reason, source)
  values (v_user, p_chat, coalesce(v_from, 'ACTIVE'), v_to, left('IA suspendue (' || coalesce(p_kind, 'refus') || ') : ' || coalesce(p_reason, ''), 300), 'ai');
  return jsonb_build_object('ok', true, 'from', v_from, 'to', v_to, 'cancelled', v_cancelled);
end $function$;

revoke all on function public.suspend_ai_not_paid(bigint, text, text, bigint) from public, anon, authenticated;
grant execute on function public.suspend_ai_not_paid(bigint, text, text, bigint) to service_role;

-- Filet de sécurité côté base : aucune réponse ne peut être programmée pour un contact suspendu,
-- quel que soit l'appelant (webhook, worker, ancienne version d'une fonction).
create or replace function public.schedule_reply(p_user uuid, p_chat bigint, p_due timestamp with time zone)
returns bigint
language plpgsql
security definer
set search_path to 'public'
as $function$
declare v_id bigint;
begin
  if exists (select 1 from public.chats where id = p_chat and (ai_suspended or ai_stopped)) then
    return null;
  end if;
  insert into public.replies(user_id, chat_id, due_at) values (p_user, p_chat, p_due)
  on conflict (chat_id) where (status = any (array['scheduled'::text, 'generating'::text]))
  do update set due_at = greatest(public.replies.due_at, excluded.due_at)
    where public.replies.status = 'scheduled'
  returning id into v_id;
  return v_id;
end $function$;

do $t$
declare
  v_chat bigint; v_r jsonb; v_sched bigint; v_row record; v_out jsonb := '{}'::jsonb; v_msgs int; v_ev int;
begin
  select id into v_chat from public.chats order by id limit 1;
  if v_chat is null then raise exception 'RESULT {"error":"chat de test introuvable"}'; end if;
  -- Une réponse en file avant la suspension (cas 10)
  insert into public.replies(user_id, chat_id, due_at, status) select user_id, id, now() + interval '1 hour', 'scheduled' from public.chats where id = v_chat
    on conflict do nothing;
  v_r := public.suspend_ai_not_paid(v_chat, 'no_pay', 'Refus explicite : « je veux pas payer »', null);
  v_out := v_out || jsonb_build_object('suspend', v_r);
  select ai_suspended, ai_suspended_source, contact_status, commercial_optout into v_row from public.chats where id = v_chat;
  v_out := v_out || jsonb_build_object('after_suspend', to_jsonb(v_row));
  v_out := v_out || jsonb_build_object('open_replies_after', (select count(*) from public.replies where chat_id = v_chat and status in ('scheduled','generating','draft')));
  -- Cas 5 : un message entrant reste enregistré ; aucune réponse ne peut être programmée (cas 7)
  insert into public.messages(user_id, chat_id, role, text) select user_id, id, 'contact', 'test interne (annulé)' from public.chats where id = v_chat;
  v_sched := public.schedule_reply((select user_id from public.chats where id = v_chat), v_chat, now());
  v_out := v_out || jsonb_build_object('schedule_reply_while_suspended', v_sched);
  -- Cas 6/7 : réponse manuelle du propriétaire → la suspension reste
  insert into public.messages(user_id, chat_id, role, text) select user_id, id, 'owner', 'réponse manuelle (annulée)' from public.chats where id = v_chat;
  update public.chats set paused_until = now() + interval '30 minutes', unread = 0 where id = v_chat;
  -- Cas 8 : paiement confirmé → statut client, IA toujours suspendue
  update public.chats set contact_status = 'CUSTOMER', status_updated_at = now() where id = v_chat;
  select ai_suspended, contact_status into v_row from public.chats where id = v_chat;
  v_out := v_out || jsonb_build_object('after_owner_reply_and_payment', to_jsonb(v_row));
  select count(*) into v_ev from public.contact_status_events where chat_id = v_chat and reason like 'IA suspendue%';
  v_out := v_out || jsonb_build_object('journal_events', v_ev);
  -- Contrainte : origine invalide refusée
  begin
    update public.chats set ai_suspended_source = 'contact' where id = v_chat;
    v_out := v_out || '{"bad_source_rejected":false}'::jsonb;
  exception when check_violation then v_out := v_out || '{"bad_source_rejected":true}'::jsonb;
  end;
  raise exception 'RESULT %', v_out;
end $t$;
rollback;
