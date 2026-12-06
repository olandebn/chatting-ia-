-- Offres archivées : retirées définitivement de la boutique (tableau de bord et IA),
-- sans supprimer l'historique des commandes qui y font référence.
alter table public.star_offers add column if not exists archived boolean not null default false;
alter table public.star_offers drop constraint if exists star_offers_archived_inactive;
alter table public.star_offers add constraint star_offers_archived_inactive check (not (archived and active));
