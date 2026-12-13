-- A report advances the finding version. Historical runs have no version
-- and must not put already reviewed findings back into review.
ALTER TABLE remediation_runs ADD COLUMN finding_version INTEGER;

CREATE VIEW remediation_activity AS
SELECT r.issue, r.code,
    CASE WHEN e.status='completed' THEN 'reviewing' ELSE 'running' END AS phase
FROM remediation_runs r
JOIN remediation_findings f ON f.issue=r.issue AND f.code=r.code
LEFT JOIN execution_processes e ON e.id=r.execution
WHERE e.status='running'
   OR (e.id IS NULL AND r.created_at>datetime('now','-2 minutes'))
   OR (e.status='completed' AND r.finding_version=f.version
       AND julianday(e.completed_at)>julianday('now','-5 minutes'));
