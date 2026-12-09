-- Médias actifs dont le fichier n'existe plus dans le stockage privé. Lecture seule : rien n'est désactivé,
-- supprimé ni modifié. Le worker ne propose plus ces médias (photo gratuite ou offre Stars).
create or replace function public.media_storage_missing(p_user uuid)
returns setof bigint
language sql stable security definer set search_path = ''
as $$
  select m.id from public.media_items m
  where m.user_id = p_user and m.active
    and not exists (select 1 from storage.objects o where o.bucket_id = 'relais-preview-media' and o.name = m.storage_path);
$$;
revoke all on function public.media_storage_missing(uuid) from public, anon, authenticated;
grant execute on function public.media_storage_missing(uuid) to service_role;
