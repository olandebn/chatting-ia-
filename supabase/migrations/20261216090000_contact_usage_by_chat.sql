-- Relais IA V6 — consommation IA par contact, calculée dans la base (une ligne par discussion).
-- Additive : une fonction de lecture seule. Aucune table, aucun réglage, aucune politique RLS, aucun droit navigateur modifiés.
-- Réservée au rôle service (API) : le navigateur ne peut pas l'appeler. Le tableau de bord n'a plus besoin de lire
-- chaque appel (des milliers de lignes) pour afficher les compteurs.
--
-- Trois périodes, sans aucune remise à zéro :
--   * historique : tous les appels réussis du contact ;
--   * depuis la réactivation : appels réussis après chats.ai_budget_reset_at (null : jamais réactivé → tout l'historique) ;
--     c'est exactement ce que le worker compte pour le budget actuel.
-- Les coûts sans tarif (error_category = 'price_missing') sont comptés à part : un coût partiel n'est jamais présenté comme complet.

create or replace function public.contact_usage_by_chat(p_user uuid)
returns table (
  chat_id bigint,
  calls_all integer, usd_all numeric, unpriced_all integer,
  calls_reset integer, usd_reset numeric, unpriced_reset integer,
  last_call_at timestamptz
)
language sql stable set search_path = public as $$
  select u.chat_id,
    count(*)::int,
    coalesce(sum(u.estimated_usd) filter (where u.error_category is distinct from 'price_missing'), 0),
    (count(*) filter (where u.error_category = 'price_missing'))::int,
    (count(*) filter (where c.ai_budget_reset_at is null or u.created_at > c.ai_budget_reset_at))::int,
    coalesce(sum(u.estimated_usd) filter (where (c.ai_budget_reset_at is null or u.created_at > c.ai_budget_reset_at) and u.error_category is distinct from 'price_missing'), 0),
    (count(*) filter (where (c.ai_budget_reset_at is null or u.created_at > c.ai_budget_reset_at) and u.error_category = 'price_missing'))::int,
    max(u.created_at)
  from public.ai_usage u
  join public.chats c on c.id = u.chat_id and c.user_id = p_user
  where u.user_id = p_user and u.outcome = 'ok' and u.chat_id is not null
  group by u.chat_id
$$;

revoke all on function public.contact_usage_by_chat(uuid) from public, anon, authenticated;
grant execute on function public.contact_usage_by_chat(uuid) to service_role;
