-- Relais IA V6 — AI Quality Center : analyses, anomalies, corrections validées, journal des décisions.
-- Migration additive : aucune table existante modifiée, aucune politique existante touchée.
--
-- Principes :
--   * Les données sources restent celles du worker (messages, replies, conversation_actions, funnel_events, ai_usage) :
--     ces tables ne stockent que le RÉSULTAT d'analyses (aucune copie des conversations).
--   * Les preuves (evidence) contiennent des identifiants techniques et au plus un court extrait (≤ 160 caractères).
--   * Lecture : le propriétaire seul (RLS user_id = auth.uid()). Écriture : uniquement les fonctions serveur
--     (service_role) qui contrôlent la propriété et journalisent chaque décision (quality_audit_log).
--   * Les corrections validées ne sont jamais injectées automatiquement dans le prompt de production.

-- ---------- Analyses (une ligne par exécution du moteur de règles) ----------
create table if not exists public.quality_runs (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  created_by uuid,
  period_start timestamptz not null,
  period_end timestamptz not null,
  ruleset text not null,
  conversations integer not null default 0,
  ai_messages integer not null default 0,
  scores jsonb not null default '{}'::jsonb,
  totals jsonb not null default '{}'::jsonb,
  constraint quality_runs_period_check check (period_end > period_start)
);
create index if not exists quality_runs_user_created_idx on public.quality_runs (user_id, created_at desc);

-- ---------- Anomalies détectées ----------
create table if not exists public.quality_anomalies (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  chat_id bigint references public.chats(id) on delete cascade,
  message_id bigint,
  reply_id bigint,
  run_id bigint references public.quality_runs(id) on delete set null,
  fingerprint text not null,
  kind text not null,
  category text not null,
  severity text not null,
  certainty text not null,
  occurred_at timestamptz not null,
  description text not null,
  evidence jsonb not null default '{}'::jsonb,
  probable_cause text,
  suggested_fix text,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint quality_anomalies_fp_unique unique (user_id, fingerprint),
  constraint quality_anomalies_category_check check (category in ('comprehension', 'naturel', 'coherence', 'actions', 'commercial', 'securite')),
  constraint quality_anomalies_severity_check check (severity in ('critical', 'high', 'medium', 'low')),
  constraint quality_anomalies_certainty_check check (certainty in ('confirmed', 'suspected')),
  constraint quality_anomalies_status_check check (status in ('open', 'in_progress', 'fixed', 'false_positive')),
  constraint quality_anomalies_text_check check (length(description) <= 500 and length(coalesce(probable_cause, '')) <= 500 and length(coalesce(suggested_fix, '')) <= 500)
);
create index if not exists quality_anomalies_user_status_idx on public.quality_anomalies (user_id, status, severity, occurred_at desc);
create index if not exists quality_anomalies_chat_idx on public.quality_anomalies (chat_id, occurred_at desc);

-- ---------- Bibliothèque de corrections validées (apprentissage supervisé) ----------
create table if not exists public.quality_corrections (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  chat_id bigint references public.chats(id) on delete set null,
  message_id bigint,
  anomaly_id bigint references public.quality_anomalies(id) on delete set null,
  situation text not null,
  contact_intent text,
  bad_reply text not null,
  recommended_reply text not null,
  rule text not null,
  explanation text,
  source text not null default 'owner',
  status text not null default 'draft',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  validated_at timestamptz,
  validated_by uuid,
  constraint quality_corrections_status_check check (status in ('draft', 'validated', 'rejected')),
  constraint quality_corrections_source_check check (source in ('owner', 'rules', 'ai_suggested')),
  constraint quality_corrections_validated_check check (status <> 'validated' or validated_at is not null),
  constraint quality_corrections_text_check check (
    length(situation) <= 600 and length(bad_reply) <= 600 and length(recommended_reply) <= 600
    and length(rule) <= 300 and length(coalesce(explanation, '')) <= 800 and length(coalesce(contact_intent, '')) <= 60)
);
create index if not exists quality_corrections_user_idx on public.quality_corrections (user_id, status, created_at desc);

-- ---------- Journal des décisions et des accès administrateur ----------
create table if not exists public.quality_audit_log (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  actor uuid not null,
  entity text not null,
  entity_id bigint,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint quality_audit_entity_check check (entity in ('anomaly', 'correction', 'run', 'simulation', 'suggestion'))
);
create index if not exists quality_audit_user_idx on public.quality_audit_log (user_id, created_at desc);
create index if not exists quality_audit_entity_idx on public.quality_audit_log (entity, entity_id);

-- ---------- Droits : lecture du propriétaire seulement, aucune écriture depuis le navigateur ----------
alter table public.quality_runs enable row level security;
alter table public.quality_anomalies enable row level security;
alter table public.quality_corrections enable row level security;
alter table public.quality_audit_log enable row level security;

revoke all on public.quality_runs, public.quality_anomalies, public.quality_corrections, public.quality_audit_log from anon, authenticated;
grant select on public.quality_runs, public.quality_anomalies, public.quality_corrections, public.quality_audit_log to authenticated;

drop policy if exists quality_runs_read on public.quality_runs;
create policy quality_runs_read on public.quality_runs for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists quality_anomalies_read on public.quality_anomalies;
create policy quality_anomalies_read on public.quality_anomalies for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists quality_corrections_read on public.quality_corrections;
create policy quality_corrections_read on public.quality_corrections for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists quality_audit_read on public.quality_audit_log;
create policy quality_audit_read on public.quality_audit_log for select to authenticated using (user_id = (select auth.uid()));
