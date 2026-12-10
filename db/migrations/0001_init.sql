-- Growth Intelligence: initial PostgreSQL schema.
-- Everything lives in the private schema "gi". On Supabase this schema is not
-- exposed through the Data API, RLS is enabled with no policies, and the
-- anon/authenticated roles have no grants: only the server (database owner
-- connection) reads or writes it. Authorization is enforced in application
-- code from the authenticated user and server-side membership records.
--
-- Timestamps that are part of the audit trail are ISO-8601 UTC text produced by
-- the application clock (Date.toISOString), so they sort lexicographically and
-- round-trip exactly into hashed report content.

CREATE SCHEMA IF NOT EXISTS gi;

-- ------------------------------------------------------------------ helpers

-- Immutable records may not change. A controlled purge path exists for data
-- deletion requests: an administrator sets gi.allow_purge = 'on' for one
-- transaction (see docs/runbook.md), which permits DELETE but never UPDATE.
CREATE OR REPLACE FUNCTION gi.forbid_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND current_setting('gi.allow_purge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION '% records are immutable', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
END;
$$;

-- ------------------------------------------------------------------ tenancy

CREATE TABLE gi.workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  per_run_budget_usd DOUBLE PRECISION NOT NULL DEFAULT 3 CHECK (per_run_budget_usd >= 0 AND per_run_budget_usd <= 25),
  total_budget_usd DOUBLE PRECISION NOT NULL DEFAULT 40 CHECK (total_budget_usd >= 0 AND total_budget_usd <= 1000),
  live_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- One row per authenticated identity (Supabase auth user id, or a local user id).
CREATE TABLE gi.users (
  id TEXT PRIMARY KEY,
  auth_subject TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL,
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE gi.workspace_members (
  workspace_id TEXT NOT NULL REFERENCES gi.workspaces(id),
  user_id TEXT NOT NULL REFERENCES gi.users(id),
  role TEXT NOT NULL CHECK (role IN ('owner', 'reviewer', 'viewer')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, user_id)
);
CREATE INDEX workspace_members_user ON gi.workspace_members (user_id);

-- Local-only password accounts (GI_AUTH_MODE=local). Never used with Supabase Auth.
CREATE TABLE gi.local_accounts (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Security-relevant actions that are not assessment state changes.
CREATE TABLE gi.audit_log (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id TEXT,
  user_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail_json TEXT NOT NULL DEFAULT '{}',
  at TEXT NOT NULL
);
CREATE TRIGGER audit_log_immutable BEFORE UPDATE OR DELETE ON gi.audit_log FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

-- ------------------------------------------------------------------ assessments

CREATE TABLE gi.businesses (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES gi.workspaces(id),
  name TEXT NOT NULL,
  canonical_domain TEXT NOT NULL,
  location TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  entity_status TEXT NOT NULL,
  corroboration_json TEXT NOT NULL DEFAULT '[]',
  operator_corrections_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
CREATE INDEX businesses_workspace ON gi.businesses (workspace_id);

CREATE TABLE gi.assessments (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES gi.workspaces(id),
  business_id TEXT NOT NULL REFERENCES gi.businesses(id),
  source_mode TEXT NOT NULL CHECK (source_mode IN ('fixture', 'live')),
  fixture_case_id TEXT,
  synthetic BOOLEAN NOT NULL,
  input_json TEXT NOT NULL,
  journey TEXT NOT NULL,
  objective TEXT NOT NULL,
  goal_confirmed BOOLEAN NOT NULL,
  state TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  versions_json TEXT NOT NULL,
  identity_choice_json TEXT,
  scope_proposal_json TEXT,
  scope_confirmation_json TEXT,
  failure_reason TEXT,
  -- Per-run integrity marker for prompt-injection/leak detection. Never exported.
  run_secret TEXT NOT NULL,
  created_by TEXT REFERENCES gi.users(id),
  rerun_of TEXT REFERENCES gi.assessments(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX assessments_workspace ON gi.assessments (workspace_id, created_at DESC);

CREATE TABLE gi.assessment_events (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  actor_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  at TEXT NOT NULL
);
CREATE INDEX assessment_events_assessment ON gi.assessment_events (assessment_id, seq);
CREATE TRIGGER assessment_events_immutable BEFORE UPDATE OR DELETE ON gi.assessment_events FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

CREATE TABLE gi.assessment_comparators (
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  business_id TEXT NOT NULL REFERENCES gi.businesses(id),
  position INTEGER NOT NULL,
  rationale TEXT NOT NULL,
  PRIMARY KEY (assessment_id, business_id)
);

CREATE TABLE gi.identity_candidates (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  candidate_key TEXT NOT NULL,
  record_json TEXT NOT NULL,
  disposition TEXT NOT NULL,
  reason TEXT NOT NULL,
  UNIQUE (assessment_id, candidate_key)
);

CREATE TABLE gi.manifests (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  revision INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (assessment_id, revision)
);
CREATE TRIGGER manifests_immutable BEFORE UPDATE OR DELETE ON gi.manifests FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

CREATE TABLE gi.collection_steps (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  adapter TEXT NOT NULL,
  source_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_task_id TEXT,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  reserved_usd DOUBLE PRECISION NOT NULL,
  observed_usd DOUBLE PRECISION,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  failure_reason TEXT
);
CREATE INDEX collection_steps_assessment ON gi.collection_steps (assessment_id, seq);

CREATE TABLE gi.evidence (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  key TEXT NOT NULL,
  subject_business_id TEXT NOT NULL REFERENCES gi.businesses(id),
  subject_role TEXT NOT NULL CHECK (subject_role IN ('target', 'declared_comparator')),
  status TEXT NOT NULL,
  record_json TEXT NOT NULL,
  content_hash TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (assessment_id, key)
);
CREATE TRIGGER evidence_immutable BEFORE UPDATE OR DELETE ON gi.evidence FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

CREATE TABLE gi.model_calls (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  role TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_text TEXT NOT NULL,
  parse_ok BOOLEAN NOT NULL,
  issues_json TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  tokens_estimated BOOLEAN NOT NULL,
  stop_reason TEXT,
  cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX model_calls_replay ON gi.model_calls (assessment_id, request_hash);
CREATE TRIGGER model_calls_immutable BEFORE UPDATE OR DELETE ON gi.model_calls FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

CREATE TABLE gi.run_usage (
  assessment_id TEXT PRIMARY KEY REFERENCES gi.assessments(id),
  model_requests INTEGER NOT NULL,
  model_input_tokens INTEGER NOT NULL,
  model_output_tokens INTEGER NOT NULL,
  tokens_estimated BOOLEAN NOT NULL,
  provider_calls INTEGER NOT NULL,
  estimated_cost_usd DOUBLE PRECISION NOT NULL,
  price_config_version TEXT NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  review_minutes DOUBLE PRECISION,
  updated_at TEXT NOT NULL
);

-- ------------------------------------------------------------------ reports & review

CREATE TABLE gi.report_versions (
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  version INTEGER NOT NULL,
  parent_version INTEGER,
  content_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_by TEXT NOT NULL,
  change_reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (assessment_id, version)
);
CREATE TRIGGER report_versions_immutable BEFORE UPDATE OR DELETE ON gi.report_versions FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

CREATE TABLE gi.review_decisions (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  report_version INTEGER NOT NULL,
  finding_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  edits_json TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  reviewer_user_id TEXT REFERENCES gi.users(id),
  at TEXT NOT NULL
);
CREATE TRIGGER review_decisions_immutable BEFORE UPDATE OR DELETE ON gi.review_decisions FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

CREATE TABLE gi.approvals (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  report_version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  evidence_set_hash TEXT NOT NULL,
  manifest_id TEXT NOT NULL,
  manifest_hash TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  reviewer_user_id TEXT REFERENCES gi.users(id),
  note TEXT,
  review_minutes DOUBLE PRECISION,
  approved_at TEXT NOT NULL
);
CREATE TRIGGER approvals_immutable BEFORE UPDATE OR DELETE ON gi.approvals FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

-- Private artifact storage. Paths are built only from application-issued IDs.
-- Immutable artifacts (approved client reports and internal records) can never
-- be overwritten or deleted; drafts and the CURRENT designation are mutable.
CREATE TABLE gi.artifacts (
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  path TEXT NOT NULL CHECK (path ~ '^as_[a-f0-9]{16}/(internal|client)/[a-zA-Z0-9.-]{1,80}$'),
  audience TEXT NOT NULL CHECK (audience IN ('internal', 'client')),
  content_type TEXT NOT NULL,
  content TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  immutable BOOLEAN NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (assessment_id, path)
);
CREATE OR REPLACE FUNCTION gi.protect_artifact() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.immutable THEN
    IF TG_OP = 'DELETE' AND current_setting('gi.allow_purge', true) = 'on' THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'artifact % is immutable', OLD.path USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER artifacts_protect BEFORE UPDATE OR DELETE ON gi.artifacts FOR EACH ROW EXECUTE FUNCTION gi.protect_artifact();

CREATE TABLE gi.exports (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  report_version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'approved')),
  html_path TEXT NOT NULL,
  json_path TEXT NOT NULL,
  approval_id TEXT REFERENCES gi.approvals(id),
  record_path TEXT,
  html_sha256 TEXT,
  json_sha256 TEXT,
  record_sha256 TEXT,
  exported_by TEXT REFERENCES gi.users(id),
  exported_at TEXT NOT NULL
);
CREATE INDEX exports_html_sha ON gi.exports (html_sha256);
CREATE INDEX exports_json_sha ON gi.exports (json_sha256);
CREATE INDEX exports_record_sha ON gi.exports (record_sha256);
CREATE TRIGGER exports_immutable BEFORE UPDATE OR DELETE ON gi.exports FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

-- ------------------------------------------------------------------ jobs & spend

-- Durable background work. A job is claimed with FOR UPDATE SKIP LOCKED and a
-- lease; it never depends on an open browser request.
CREATE TABLE gi.jobs (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES gi.workspaces(id),
  assessment_id TEXT NOT NULL REFERENCES gi.assessments(id),
  kind TEXT NOT NULL CHECK (kind IN ('run_assessment')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 30,
  run_after TEXT NOT NULL,
  lease_owner TEXT,
  lease_until TEXT,
  heartbeat_at TEXT,
  progress_json TEXT NOT NULL DEFAULT '{}',
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX jobs_claim ON gi.jobs (status, run_after);
CREATE UNIQUE INDEX jobs_one_active_per_assessment ON gi.jobs (assessment_id) WHERE status IN ('queued', 'running');

-- Persistent spend ledger. Worst-case cost is reserved before any paid call
-- (under the workspace row lock) and settled with the observed cost after it.
CREATE TABLE gi.usage_ledger (
  id TEXT PRIMARY KEY,
  seq BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES gi.workspaces(id),
  assessment_id TEXT REFERENCES gi.assessments(id),
  provider TEXT NOT NULL,
  operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('reserved', 'settled', 'released')),
  reserved_usd DOUBLE PRECISION NOT NULL CHECK (reserved_usd >= 0),
  actual_usd DOUBLE PRECISION CHECK (actual_usd IS NULL OR actual_usd >= 0),
  units_json TEXT NOT NULL DEFAULT '{}',
  price_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  settled_at TEXT
);
CREATE INDEX usage_ledger_workspace ON gi.usage_ledger (workspace_id, status);
CREATE INDEX usage_ledger_assessment ON gi.usage_ledger (assessment_id, status);

-- Human review of the proposed evaluation set's provisional references.
CREATE TABLE gi.eval_reviews (
  seq BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES gi.workspaces(id),
  case_id TEXT NOT NULL,
  reference_hash TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('confirmed', 'corrected', 'rejected')),
  note TEXT NOT NULL,
  reviewer_user_id TEXT NOT NULL REFERENCES gi.users(id),
  at TEXT NOT NULL
);
CREATE TRIGGER eval_reviews_immutable BEFORE UPDATE OR DELETE ON gi.eval_reviews FOR EACH ROW EXECUTE FUNCTION gi.forbid_change();

-- ------------------------------------------------------------------ lock down

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'gi' LOOP
    EXECUTE format('ALTER TABLE gi.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA gi FROM anon';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA gi FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON SCHEMA gi FROM authenticated';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA gi FROM authenticated';
  END IF;
  EXECUTE 'REVOKE ALL ON SCHEMA gi FROM PUBLIC';
END;
$$;
