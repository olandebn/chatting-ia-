-- Relais IA V5 — description interne des médias du catalogue.
-- Sert uniquement à choisir la photo qui correspond à la demande (selfie, de face, miroir…).
-- Jamais envoyée au contact (seule la légende l'est). Écrite par la fonction media-catalog
-- (service_role, propriétaire vérifié) : aucun nouveau droit UPDATE pour « authenticated ».
alter table public.media_items add column if not exists description text;
alter table public.media_items drop constraint if exists media_items_description_len;
alter table public.media_items add constraint media_items_description_len check (description is null or char_length(description) <= 300);
comment on column public.media_items.description is 'Description interne (non envoyée) utilisée pour faire correspondre la photo à la demande du contact.';
