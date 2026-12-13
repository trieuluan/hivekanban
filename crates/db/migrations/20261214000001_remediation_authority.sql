-- A technical question is a pending evidence gap, never an Owner grant.
ALTER TABLE remediation_findings ADD COLUMN captain_pending INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remediation_findings ADD COLUMN captain_session BLOB;
ALTER TABLE remediation_findings ADD COLUMN captain_question TEXT;
CREATE INDEX remediation_captain_pending ON remediation_findings(issue) WHERE captain_pending=1;

-- Keep new completed runs in review until a report advances the version.
-- Do not reopen old decisions whose legacy review window already expired.
ALTER TABLE remediation_runs ADD COLUMN review_session BLOB;
DROP VIEW remediation_activity;
CREATE VIEW remediation_activity AS
SELECT r.issue, r.code,
    CASE WHEN e.status='completed' THEN 'reviewing' ELSE 'running' END AS phase
FROM remediation_runs r
JOIN remediation_findings f ON f.issue=r.issue AND f.code=r.code
LEFT JOIN execution_processes e ON e.id=r.execution
WHERE e.status='running'
   OR (e.id IS NULL AND r.created_at>datetime('now','-2 minutes'))
   OR (e.status='completed' AND r.finding_version=f.version
       AND (r.review_session IS NOT NULL OR julianday(e.completed_at)>julianday('now','-5 minutes')));
