-- NULL means the provider did not report this measurement.
ALTER TABLE remediation_usage ADD COLUMN cache_read INTEGER;
ALTER TABLE remediation_usage ADD COLUMN cache_write INTEGER;
CREATE TABLE captain_turns (
 execution BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
 issue BLOB REFERENCES issues(id) ON DELETE SET NULL
);
CREATE INDEX captain_turns_card ON captain_turns(issue);
-- Persist only redacted preparation receipts. Retain consumed grants on upgrade.
ALTER TABLE remediation_findings ADD COLUMN preparation TEXT NOT NULL DEFAULT '';
ALTER TABLE remediation_runs ADD COLUMN preparation TEXT NOT NULL DEFAULT '';
UPDATE remediation_findings SET strategy='preflight',version=version+1,notice_count=0,notified_at=NULL
 WHERE kind='EXTERNAL_LIMIT' AND decision LIKE 'resume:%' AND grant_once=1
 AND strategy='' AND local_remaining IS NULL AND paused=0 AND grant_session IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM remediation_activity a WHERE a.issue=remediation_findings.issue);
CREATE TABLE remediation_investigations (
 issue BLOB NOT NULL,
 code TEXT NOT NULL,
 decision_id BLOB NOT NULL REFERENCES remediation_decisions(id) ON DELETE CASCADE,
 approach TEXT NOT NULL,
 PRIMARY KEY(decision_id, approach)
);
