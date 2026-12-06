-- Relais IA V6 — catalogue commercial Telegram Stars.
-- Garde-fous en base (valables quel que soit le client : tableau de bord, API, SQL) :
-- 1. Une offre annonce son nombre exact de photos (required_media). Elle ne peut être active que si elle est complète.
-- 2. Seule la livraison « lien de facture du bot » peut être active : c'est la seule dont Telegram confirme le paiement
--    au bot (pré-validation + successful_payment). Un média payant envoyé via la connexion Business n'a produit
--    aucune mise à jour ni transaction côté bot lors du test réel du 6 décembre 2026.
-- 3. Une offre réservée aux adultes n'est jamais active en Stars.
-- 4. Seule une photo « payante » peut être liée à une offre, et une photo liée ne peut pas redevenir gratuite.
-- 5. Si une photo liée est désactivée, supprimée ou retirée, l'offre active devient inactive automatiquement.

alter table public.star_offers
  add column if not exists required_media integer not null default 1;
do $$ begin
  alter table public.star_offers add constraint star_offers_required_media_check check (required_media between 1 and 20);
exception when duplicate_object then null; end $$;

-- Hypothèse de rentabilité saisie par le propriétaire (valeur nette d'une Star en USD). Jamais devinée par le système.
alter table public.bot_settings
  add column if not exists star_value_usd numeric(10,4);
do $$ begin
  alter table public.bot_settings add constraint bot_settings_star_value_usd_check check (star_value_usd is null or (star_value_usd >= 0 and star_value_usd <= 1));
exception when duplicate_object then null; end $$;

-- Raison pour laquelle une offre ne peut pas être vendue (null = vendable).
create or replace function public.star_offer_problem(p_offer_id bigint, p_delivery text, p_adult boolean, p_required integer, p_user uuid)
returns text language plpgsql stable security definer set search_path = public as $$
declare linked integer; ok integer;
begin
  if p_adult then return 'Contenu réservé aux adultes : jamais vendu en Telegram Stars'; end if;
  if p_delivery <> 'invoice_link' then return 'Livraison « média payant » non vérifiable par le serveur : choisis « Photos livrées après paiement »'; end if;
  select count(*), count(*) filter (where m.active and m.tier = 'paid' and m.user_id = p_user)
    into linked, ok
    from public.star_offer_media sm join public.media_items m on m.id = sm.media_id
   where sm.offer_id = p_offer_id;
  if ok < p_required then return format('Offre incomplète : %s photo(s) sur %s', ok, p_required); end if;
  if linked > p_required then return format('Trop de photos : %s pour %s prévue(s)', linked, p_required); end if;
  if ok <> linked then return 'Une photo liée est inactive ou gratuite'; end if;
  return null;
end $$;
revoke all on function public.star_offer_problem(bigint, text, boolean, integer, uuid) from public, anon;
grant execute on function public.star_offer_problem(bigint, text, boolean, integer, uuid) to authenticated, service_role;

-- 1-3 : activation refusée tant que l'offre n'est pas vendable.
create or replace function public.star_offers_guard() returns trigger language plpgsql security definer set search_path = public as $$
declare problem text;
begin
  if new.active then
    problem := public.star_offer_problem(new.id, new.delivery, new.adult_only, new.required_media, new.user_id);
    if problem is not null then
      raise exception 'Publication impossible : %', problem using errcode = 'check_violation';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists star_offers_guard on public.star_offers;
create trigger star_offers_guard before insert or update of active, delivery, adult_only, required_media on public.star_offers
  for each row execute function public.star_offers_guard();

-- 4 : seule une photo payante peut être liée.
create or replace function public.star_offer_media_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.media_items m join public.star_offers o on o.id = new.offer_id
                  where m.id = new.media_id and m.tier = 'paid' and m.user_id = o.user_id) then
    raise exception 'Seule une photo payante de ta bibliothèque peut être liée à une offre Stars' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists star_offer_media_guard on public.star_offer_media;
create trigger star_offer_media_guard before insert or update on public.star_offer_media
  for each row execute function public.star_offer_media_guard();

create or replace function public.media_items_paid_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.tier <> 'paid' and exists (select 1 from public.star_offer_media where media_id = new.id) then
    raise exception 'Cette photo appartient à une offre Stars : retire-la de l''offre avant de la rendre gratuite' using errcode = 'check_violation';
  end if;
  return new;
end $$;
drop trigger if exists media_items_paid_guard on public.media_items;
create trigger media_items_paid_guard before update of tier on public.media_items
  for each row execute function public.media_items_paid_guard();

-- 5 : une offre active qui devient incomplète est désactivée (jamais l'inverse : la publication reste manuelle).
create or replace function public.star_offers_auto_deactivate() returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.star_offers o set active = false, updated_at = now()
   where o.active and public.star_offer_problem(o.id, o.delivery, o.adult_only, o.required_media, o.user_id) is not null;
  return null;
end $$;
drop trigger if exists star_offer_media_recheck on public.star_offer_media;
create trigger star_offer_media_recheck after insert or update or delete on public.star_offer_media
  for each statement execute function public.star_offers_auto_deactivate();
drop trigger if exists media_items_recheck on public.media_items;
create trigger media_items_recheck after update of active, tier or delete on public.media_items
  for each statement execute function public.star_offers_auto_deactivate();
