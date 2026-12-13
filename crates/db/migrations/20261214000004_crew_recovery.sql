-- Older grants stay pinned. Recovery requires an explicit local decision.
ALTER TABLE remediation_findings ADD COLUMN recovery INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remediation_findings ADD COLUMN stalls INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remediation_findings ADD COLUMN strategy TEXT NOT NULL DEFAULT '';
ALTER TABLE remediation_findings ADD COLUMN goal TEXT NOT NULL DEFAULT '';
ALTER TABLE remediation_findings ADD COLUMN recovery_limit INTEGER NOT NULL DEFAULT 3;
ALTER TABLE remediation_findings ADD COLUMN retry_at TEXT;
ALTER TABLE remediation_findings ADD COLUMN checks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remediation_findings ADD COLUMN permitted_targets TEXT NOT NULL DEFAULT '[]';
ALTER TABLE remediation_runs ADD COLUMN before_tree TEXT;
ALTER TABLE remediation_runs ADD COLUMN after_tree TEXT;
ALTER TABLE remediation_runs ADD COLUMN proof TEXT;
ALTER TABLE remediation_runs ADD COLUMN strategy TEXT NOT NULL DEFAULT '';
ALTER TABLE remediation_runs ADD COLUMN worker TEXT;
ALTER TABLE remediation_decisions ADD COLUMN recovery INTEGER NOT NULL DEFAULT 0;
CREATE INDEX remediation_review ON remediation_runs(issue,code,finding_version);

-- A failed CLI on an opted-in local repair needs Captain review too.
-- Stopped processes and every other grant remain non-retryable.
DROP VIEW remediation_activity;
CREATE VIEW remediation_activity AS
SELECT r.issue,r.code,
    CASE WHEN e.status IN ('completed','failed') THEN 'reviewing' ELSE 'running' END AS phase
FROM remediation_runs r
JOIN remediation_findings f ON f.issue=r.issue AND f.code=r.code
LEFT JOIN execution_processes e ON e.id=r.execution
WHERE e.status='running'
   OR (e.id IS NULL AND r.created_at>datetime('now','-2 minutes'))
   OR ((e.status='completed' OR (e.status='failed' AND f.recovery=1 AND r.review_session IS NOT NULL))
       AND r.finding_version=f.version
       AND (r.review_session IS NOT NULL OR julianday(e.completed_at)>julianday('now','-5 minutes')));
