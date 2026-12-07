-- Relais IA V6 — offres Stars envoyées MANUELLEMENT depuis le tableau de bord (photo seule ou pack, prix au choix).
-- Additive et rejouable : colonnes facultatives, index partiels, valeurs d'événements ajoutées. Rien n'est retiré,
-- aucune donnée modifiée, aucun droit ni politique RLS changés (les commandes restent lisibles par leur seul propriétaire,
-- écrites uniquement par le rôle service).
--
-- Les ventes manuelles réutilisent star_orders, les mêmes événements de paiement et la même livraison que les ventes
-- automatiques. Une commande manuelle garde une COPIE de ce qui a été vendu (titre, description, photos, prix) :
-- modifier ou désactiver un pack ensuite ne change pas ce que le client a acheté.

alter table public.star_orders add column if not exists source text not null default 'auto';
alter table public.star_orders add column if not exists title text;
alter table public.star_orders add column if not exists description text;
alter table public.star_orders add column if not exists media_ids bigint[];
alter table public.star_orders add column if not exists request_id text;

do $$ begin
  alter table public.star_orders add constraint star_orders_source_check check (source in ('auto', 'manual'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.star_orders add constraint star_orders_manual_fields_check check (
    (title is null or length(title) between 1 and 32)
    and (description is null or length(description) between 1 and 255)
    and (media_ids is null or cardinality(media_ids) between 1 and 10)
    and (request_id is null or length(request_id) between 8 and 64));
exception when duplicate_object then null; end $$;

-- Double clic, double envoi du formulaire, nouvelle tentative réseau : une seule commande par demande.
create unique index if not exists star_orders_request_once on public.star_orders (user_id, request_id) where request_id is not null;
-- Même sélection de photos déjà proposée à ce contact et pas encore payée : aucun second envoi (complète star_orders_one_open,
-- qui ne couvre pas les photos vendues hors pack, offer_id nul).
create unique index if not exists star_orders_manual_one_open on public.star_orders (chat_id, (array_to_string(media_ids, ',')))
  where status = 'offered' and media_ids is not null;

-- Types d'événements : stars_manual_offer (nouveau) ; stars_delivery_failed et budget_closing_skipped étaient déjà
-- utilisés par le code mais refusés par la contrainte (insertions rejetées et seulement journalisées).
alter table public.funnel_events drop constraint if exists funnel_events_kind_check;
alter table public.funnel_events add constraint funnel_events_kind_check check (kind = any (array[
  'intent','offer_presented','offer_skipped','link_click','declined','stop_request','payment_problem','purchase_claimed',
  'complaint','quality_fix','ai_failure','ai_outage_alert','claim_blocked','handoff','media_sent','ai_fallback_used',
  'commercial_optout','do_not_contact','followup_avoided','ai_call_avoided','stars_offer_presented','stars_paid',
  'stars_delivered','stars_refunded','ai_budget_reached','status_change',
  'budget_would_suspend','soft_offer_attempt','ai_suspended_budget','ai_suspended_not_paid',
  'stars_manual_offer','stars_delivery_failed','budget_closing_skipped'
]::text[]));
