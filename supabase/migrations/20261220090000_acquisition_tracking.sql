-- Provenance Instagram → Telegram, sans deviner : un lien suivi par emplacement (bio, story, post…), des clics
-- comptés sans aucune donnée personnelle, et une attribution d'un contact SEULEMENT quand son message contient la
-- phrase pré-remplie de ce lien. Sinon la provenance reste « inconnue ». Additif : aucune donnée existante modifiée.

create table if not exists public.acquisition_links (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  code text not null unique check (code ~ '^[A-Za-z0-9_-]{10,32}$'),
  source text not null check (source in ('instagram','tiktok','threads','x','other')),
  placement text not null default 'other' check (placement in ('bio','story','post','reel','dm','other')),
  label text not null check (length(label) between 1 and 80),
  target_url text not null check (target_url ~ '^https://t\.me/[A-Za-z0-9_]{4,64}/?$'),
  prefill text check (prefill is null or length(prefill) between 6 and 64),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists acquisition_links_prefill_uniq on public.acquisition_links (user_id, lower(prefill)) where prefill is not null and active;

create table if not exists public.acquisition_clicks (
  id bigserial primary key,
  link_id bigint not null references public.acquisition_links(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists acquisition_clicks_link_time on public.acquisition_clicks (link_id, created_at);

alter table public.chats add column if not exists acquisition_link_id bigint references public.acquisition_links(id) on delete set null;
alter table public.chats add column if not exists acquisition_at timestamptz;

alter table public.acquisition_links enable row level security;
alter table public.acquisition_clicks enable row level security;
drop policy if exists acquisition_links_owner on public.acquisition_links;
create policy acquisition_links_owner on public.acquisition_links for select to authenticated using (user_id = auth.uid());
drop policy if exists acquisition_clicks_owner on public.acquisition_clicks;
create policy acquisition_clicks_owner on public.acquisition_clicks for select to authenticated
  using (exists (select 1 from public.acquisition_links l where l.id = link_id and l.user_id = auth.uid()));
revoke insert, update, delete on public.acquisition_links, public.acquisition_clicks from anon, authenticated;
revoke all on public.acquisition_links, public.acquisition_clicks from anon;

-- Clic compté (sans IP, sans appareil, sans identifiant) ; renvoie la destination et la phrase pré-remplie.
create or replace function public.track_acquisition_click(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare l public.acquisition_links;
begin
  select * into l from public.acquisition_links where code = p_code and active;
  if l.id is null then return null; end if;
  insert into public.acquisition_clicks(link_id) values (l.id);
  return jsonb_build_object('target_url', l.target_url, 'prefill', l.prefill);
end $$;
revoke all on function public.track_acquisition_click(text) from public, anon, authenticated;
grant execute on function public.track_acquisition_click(text) to service_role;
