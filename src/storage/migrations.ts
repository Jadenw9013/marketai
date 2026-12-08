/**
 * Append-only migrations. Workspace/business/assessment scope exists from the
 * first migration; with one local workspace it does not by itself create
 * multi-tenant security (a later release gate).
 */
export const MIGRATIONS: { id: number; name: string; sql: string }[] = [
  {
    id: 1,
    name: 'initial',
    sql: `
CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE businesses (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  name TEXT NOT NULL,
  canonical_domain TEXT NOT NULL,
  location TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  entity_status TEXT NOT NULL,
  corroboration_json TEXT NOT NULL DEFAULT '[]',
  operator_corrections_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE assessments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  business_id TEXT NOT NULL REFERENCES businesses(id),
  source_mode TEXT NOT NULL CHECK (source_mode IN ('fixture', 'live')),
  fixture_case_id TEXT,
  synthetic INTEGER NOT NULL,
  input_json TEXT NOT NULL,
  journey TEXT NOT NULL,
  objective TEXT NOT NULL,
  goal_confirmed INTEGER NOT NULL,
  state TEXT NOT NULL,
  limits_json TEXT NOT NULL,
  versions_json TEXT NOT NULL,
  identity_choice_json TEXT,
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE assessment_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  from_state TEXT NOT NULL,
  to_state TEXT NOT NULL,
  actor_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE assessment_comparators (
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  business_id TEXT NOT NULL REFERENCES businesses(id),
  position INTEGER NOT NULL,
  rationale TEXT NOT NULL,
  PRIMARY KEY (assessment_id, business_id)
);

CREATE TABLE identity_candidates (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  candidate_key TEXT NOT NULL,
  record_json TEXT NOT NULL,
  disposition TEXT NOT NULL,
  reason TEXT NOT NULL,
  UNIQUE (assessment_id, candidate_key)
);

CREATE TABLE manifests (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  revision INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (assessment_id, revision)
);

CREATE TABLE collection_steps (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  adapter TEXT NOT NULL,
  source_id TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  provider_task_id TEXT,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL,
  reserved_usd REAL NOT NULL,
  observed_usd REAL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  failure_reason TEXT
);

CREATE TABLE evidence (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  key TEXT NOT NULL,
  subject_business_id TEXT NOT NULL REFERENCES businesses(id),
  subject_role TEXT NOT NULL CHECK (subject_role IN ('target', 'declared_comparator')),
  status TEXT NOT NULL,
  record_json TEXT NOT NULL,
  content_hash TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (assessment_id, key)
);

CREATE TABLE model_calls (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  role TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response_text TEXT NOT NULL,
  parse_ok INTEGER NOT NULL,
  issues_json TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  tokens_estimated INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE report_versions (
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  version INTEGER NOT NULL,
  parent_version INTEGER,
  content_json TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  created_by TEXT NOT NULL,
  change_reason TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (assessment_id, version)
);

CREATE TABLE review_decisions (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  report_version INTEGER NOT NULL,
  finding_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  reason TEXT,
  edits_json TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  report_version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  note TEXT,
  review_minutes REAL,
  approved_at TEXT NOT NULL
);

CREATE TABLE exports (
  id TEXT PRIMARY KEY,
  assessment_id TEXT NOT NULL REFERENCES assessments(id),
  report_version INTEGER NOT NULL,
  content_hash TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('draft', 'approved')),
  html_path TEXT NOT NULL,
  json_path TEXT NOT NULL,
  exported_at TEXT NOT NULL
);

CREATE TABLE run_usage (
  assessment_id TEXT PRIMARY KEY REFERENCES assessments(id),
  model_requests INTEGER NOT NULL,
  model_input_tokens INTEGER NOT NULL,
  model_output_tokens INTEGER NOT NULL,
  tokens_estimated INTEGER NOT NULL,
  provider_calls INTEGER NOT NULL,
  estimated_cost_usd REAL NOT NULL,
  price_config_version TEXT NOT NULL,
  elapsed_ms INTEGER NOT NULL,
  review_minutes REAL,
  updated_at TEXT NOT NULL
);

-- Immutable records: evidence, manifests, report versions, review decisions, approvals.
CREATE TRIGGER evidence_no_update BEFORE UPDATE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence is immutable'); END;
CREATE TRIGGER evidence_no_delete BEFORE DELETE ON evidence BEGIN SELECT RAISE(ABORT, 'evidence is immutable'); END;
CREATE TRIGGER manifests_no_update BEFORE UPDATE ON manifests BEGIN SELECT RAISE(ABORT, 'manifests are immutable'); END;
CREATE TRIGGER manifests_no_delete BEFORE DELETE ON manifests BEGIN SELECT RAISE(ABORT, 'manifests are immutable'); END;
CREATE TRIGGER report_versions_no_update BEFORE UPDATE ON report_versions BEGIN SELECT RAISE(ABORT, 'report versions are immutable'); END;
CREATE TRIGGER report_versions_no_delete BEFORE DELETE ON report_versions BEGIN SELECT RAISE(ABORT, 'report versions are immutable'); END;
CREATE TRIGGER review_decisions_no_update BEFORE UPDATE ON review_decisions BEGIN SELECT RAISE(ABORT, 'review decisions are immutable'); END;
CREATE TRIGGER review_decisions_no_delete BEFORE DELETE ON review_decisions BEGIN SELECT RAISE(ABORT, 'review decisions are immutable'); END;
CREATE TRIGGER approvals_no_update BEFORE UPDATE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals are immutable'); END;
CREATE TRIGGER approvals_no_delete BEFORE DELETE ON approvals BEGIN SELECT RAISE(ABORT, 'approvals are immutable'); END;
`,
  },
  {
    id: 2,
    name: 'approval-binding-and-export-audiences',
    sql: `
-- Approval binds to the evidence state and manifest it was granted against,
-- not only to the report version and content hash.
ALTER TABLE approvals ADD COLUMN evidence_set_hash TEXT;
ALTER TABLE approvals ADD COLUMN manifest_id TEXT;
ALTER TABLE approvals ADD COLUMN manifest_hash TEXT;

-- kind 'approved' = client report (html + json) plus the internal assessment record.
ALTER TABLE exports ADD COLUMN approval_id TEXT;
ALTER TABLE exports ADD COLUMN record_path TEXT;
ALTER TABLE exports ADD COLUMN html_sha256 TEXT;
ALTER TABLE exports ADD COLUMN json_sha256 TEXT;
ALTER TABLE exports ADD COLUMN record_sha256 TEXT;
CREATE INDEX exports_html_sha ON exports (html_sha256);
CREATE INDEX exports_json_sha ON exports (json_sha256);
CREATE TRIGGER exports_no_update BEFORE UPDATE ON exports BEGIN SELECT RAISE(ABORT, 'export records are immutable'); END;
CREATE TRIGGER exports_no_delete BEFORE DELETE ON exports BEGIN SELECT RAISE(ABORT, 'export records are immutable'); END;
`,
  },
];
