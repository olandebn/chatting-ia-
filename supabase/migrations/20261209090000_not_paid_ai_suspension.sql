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
