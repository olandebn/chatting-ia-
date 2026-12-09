-- Journal des actions : les suspensions de l'IA (« Pas payé », budget par contact) étaient refusées par la contrainte
-- et perdues en silence (le journal n'interrompt pas le tour). On les autorise. Additif, aucune donnée modifiée.
alter table public.conversation_actions drop constraint if exists conversation_actions_action_check;
alter table public.conversation_actions add constraint conversation_actions_action_check check (action in (
  'SEND_FREE_PHOTO','SEND_FREE_VIDEO','SEND_PAID_MEDIA','PRESENT_OFFER','CREATE_PAYMENT_LINK','CHECK_PAYMENT_STATUS','SEND_TEXT','HANDOFF_TO_HUMAN',
  'PRESENT_STARS_OFFER','DELIVER_STARS_ORDER','RECORD_REFUSAL','SUSPEND_AI','SUSPEND_AI_BUDGET'));
