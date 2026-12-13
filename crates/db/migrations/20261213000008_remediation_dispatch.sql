-- Grants stay card-scoped. Remember which Crew session to point Captain to.
ALTER TABLE remediation_findings ADD COLUMN grant_session BLOB;
ALTER TABLE remediation_findings ADD COLUMN notified_at TEXT;
ALTER TABLE remediation_findings ADD COLUMN notice_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remediation_runs ADD COLUMN reserved_grant INTEGER NOT NULL DEFAULT 0;
CREATE INDEX remediation_pending_grants ON remediation_findings(issue) WHERE grant_once=1;
