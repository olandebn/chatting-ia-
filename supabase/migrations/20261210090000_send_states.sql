-- Relais IA — états d'envoi Telegram explicites (fiabilité des envois).
-- Migration additive : aucune donnée modifiée, aucune politique RLS ni aucun droit changé.
-- À appliquer AVANT de déployer le worker, le webhook et l'API correspondants (ils écrivent ces statuts).
--
-- Cycle d'une réponse : scheduled → generating → sending → sent | failed | unconfirmed
--   sending      : appel Telegram en cours. Jamais repris par claim_due_replies (qui ne reprend que « generating ») :
--                  un worker interrompu pendant l'envoi ne provoque plus de second envoi.
--   unconfirmed  : Telegram n'a pas répondu (délai, coupure, worker arrêté). Le message est peut-être arrivé :
--                  aucun nouvel essai automatique ; vérification manuelle par le propriétaire (Telegram ne permet pas de confirmer).
--
-- Index unique « une réponse ouverte par discussion » inchangé (scheduled, generating) : un message du contact
-- arrivé pendant l'envoi programme bien une nouvelle réponse au lieu d'être ignoré.

alter table public.replies drop constraint if exists replies_status_check;
alter table public.replies add constraint replies_status_check
  check (status = any (array['scheduled', 'generating', 'sending', 'draft', 'sent', 'cancelled', 'skipped', 'failed', 'unconfirmed']));

-- Balayage des envois interrompus (worker, chaque minute) et réconciliation par réponse.
create index if not exists replies_sending_idx on public.replies (claimed_at) where status = 'sending';
create index if not exists conversation_actions_reply on public.conversation_actions (reply_id) where reply_id is not null;
