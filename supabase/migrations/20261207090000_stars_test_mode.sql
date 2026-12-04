-- Relais IA — mode test Telegram Stars et diagnostic des paiements (additif).
-- Un contact marqué stars_test peut recevoir les offres Stars même si la vente est désactivée pour tous les autres.
alter table public.chats add column if not exists stars_test boolean not null default false;

alter table public.star_payment_events drop constraint if exists star_payment_events_kind_check;
alter table public.star_payment_events add constraint star_payment_events_kind_check check (kind in (
  'pre_checkout_ok','pre_checkout_rejected','successful_payment','purchased_paid_media','refunded_payment','refund_requested',
  'refund_failed','duplicate_ignored','unknown_payload','diagnostic','reconciled'));
