-- Relais IA V5 — identifiant Telegram explicitement autorisé pour les envois Stars de test (additif).
-- Modifiable uniquement via l'Edge Function api (administrateur) : aucun droit UPDATE n'est accordé au navigateur.
alter table public.bot_settings add column if not exists stars_test_tg_user_id bigint;
alter table public.bot_settings drop constraint if exists bot_settings_stars_test_tg_user_id_check;
alter table public.bot_settings add constraint bot_settings_stars_test_tg_user_id_check check (stars_test_tg_user_id is null or stars_test_tg_user_id > 0);
