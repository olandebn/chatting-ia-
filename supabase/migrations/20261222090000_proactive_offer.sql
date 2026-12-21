-- Offre Stars proposée d'elle-même, une fois par contact (réglage du propriétaire, désactivé par défaut).
-- Additive et rejouable : aucune donnée modifiée, aucun droit changé.
alter table public.bot_settings add column if not exists proactive_offer boolean not null default false;
