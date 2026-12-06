-- Types d'événements utilisés par le code mais refusés par les contraintes (insertions rejetées, journalisées en erreur) :
--   funnel_events : budget_would_suspend (simulation du budget par contact), soft_offer_attempt, ai_suspended_budget,
--                   ai_suspended_not_paid (« Pas payé ») ;
--   events        : resume_requested, ai_resumed, ai_resumed_purchase.
-- Additive : on ajoute des valeurs permises, rien n'est retiré ; aucune donnée, aucun droit, aucune politique RLS modifiés.
alter table public.funnel_events drop constraint if exists funnel_events_kind_check;
alter table public.funnel_events add constraint funnel_events_kind_check check (kind = any (array[
  'intent','offer_presented','offer_skipped','link_click','declined','stop_request','payment_problem','purchase_claimed',
  'complaint','quality_fix','ai_failure','ai_outage_alert','claim_blocked','handoff','media_sent','ai_fallback_used',
  'commercial_optout','do_not_contact','followup_avoided','ai_call_avoided','stars_offer_presented','stars_paid',
  'stars_delivered','stars_refunded','ai_budget_reached','status_change',
  'budget_would_suspend','soft_offer_attempt','ai_suspended_budget','ai_suspended_not_paid'
]::text[]));

alter table public.events drop constraint if exists events_kind_check;
alter table public.events add constraint events_kind_check check (kind = any (array[
  'received','owner','ai_sent','draft','link_sent',
  'resume_requested','ai_resumed','ai_resumed_purchase'
]::text[]));
