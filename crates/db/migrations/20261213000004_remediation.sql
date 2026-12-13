CREATE TABLE remediation_findings (
  issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('PASS','FIXABLE_BUG','EVIDENCE_GAP','DESIGN_DECISION','EXTERNAL_LIMIT')),
  evidence TEXT NOT NULL,
  baseline TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  decision TEXT NOT NULL DEFAULT '',
  grant_once INTEGER NOT NULL DEFAULT 0,
  paused INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(issue,code)
);
CREATE TABLE remediation_runs (
  execution BLOB PRIMARY KEY,
  issue BLOB NOT NULL,
  code TEXT NOT NULL,
  kind TEXT NOT NULL,
  fresh INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT(datetime('now','subsec')),
  FOREIGN KEY(issue,code) REFERENCES remediation_findings(issue,code) ON DELETE CASCADE
);
CREATE INDEX remediation_run_issue ON remediation_runs(issue,code);
CREATE TABLE remediation_usage (
  execution BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
  input INTEGER,
  output INTEGER,
  cost REAL,
  source TEXT NOT NULL
);
CREATE TABLE remediation_decisions (
  id BLOB PRIMARY KEY,
  issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  decision TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT(datetime('now','subsec'))
);
