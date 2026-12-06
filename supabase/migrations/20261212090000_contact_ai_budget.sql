-- Relais IA V6 — rentabilité des conversations : budget IA par contact et première évocation des offres.
-- Migration additive. Aucune politique RLS ni aucun droit navigateur modifiés : les nouveaux réglages de bot_settings
-- ne sont pas dans les droits UPDATE par colonne du rôle authenticated ; ils s'écrivent par l'API (administrateurs).
--
-- Réutilise l'existant :
--   * suspension : chats.ai_suspended (+ date, motif) avec une nouvelle origine 'budget' (« À examiner ») ;
--     la catégorie commerciale (contact_status) n'est PAS modifiée : un budget épuisé n'est jamais un « Pas payé » ;
--   * coûts : ai_usage (chat_id, estimated_usd) ; offres : funnel_events / star_orders ; paiements : payments, star_orders.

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

-- Coût par contact : lecture par discussion (le worker la fait avant chaque appel IA).
create index if not exists ai_usage_chat_created_idx on public.ai_usage (chat_id, created_at) where chat_id is not null;
create index if not exists chats_ai_budget_idx on public.chats (user_id) where ai_suspended and ai_suspended_source = 'budget';
