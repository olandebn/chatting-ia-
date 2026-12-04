-- Relais IA V5 — retrait du droit TRUNCATE accordé par défaut aux rôles clients sur les tables V5.
-- TRUNCATE ignore la RLS. Aucun code, fonction SQL ni tâche cron ne l'utilise ; postgres et service_role le conservent.
-- L'API REST de Supabase ne l'expose pas : ce retrait ferme une porte inutile sans changer aucun comportement.
revoke truncate on table
  public.star_offers, public.star_offer_media, public.star_orders,
  public.offer_declines, public.contact_status_events
from anon, authenticated;
