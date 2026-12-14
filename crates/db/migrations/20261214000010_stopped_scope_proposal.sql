-- A closed local run can support a new proposal, never another execution.
-- The review already advanced the version by one and recorded its outcome.
CREATE VIEW remediation_proposable AS
SELECT f.issue, f.code, f.version, f.grant_session, r.execution
FROM remediation_findings f
JOIN remediation_runs r ON r.issue=f.issue AND r.code=f.code AND r.finding_version=f.version-1
JOIN execution_processes e ON e.id=r.execution AND e.session_id=f.grant_session
JOIN sessions s ON s.id=e.session_id
JOIN workspaces w ON w.id=s.workspace_id AND w.archived=0
JOIN issue_workspaces iw ON iw.workspace_id=w.id AND iw.issue_id=f.issue
JOIN issues i ON i.id=f.issue
JOIN project_statuses ps ON ps.id=i.status_id AND ps.is_terminal=0 AND ps.hidden=0
WHERE f.kind!='PASS' AND f.paused=1 AND f.local_remaining IS NOT NULL
  AND f.grant_once=0 AND f.decision LIKE 'resume: %' AND f.report_session=f.grant_session
  AND f.strategy='' AND f.captain_pending=0 AND f.retry_at IS NULL
  AND f.restore_plan='' AND f.resolution='' AND f.brief=''
  AND r.reserved_grant=1 AND r.review_session=f.grant_session
  AND r.local_outcome IN ('blocked','environment_ready','change_ready','test_advanced')
  AND e.status='completed' AND e.dropped=0
  AND NOT EXISTS (SELECT 1 FROM remediation_activity a WHERE a.issue=f.issue)
  AND NOT EXISTS (SELECT 1 FROM remediation_findings other WHERE other.issue=f.issue
      AND other.kind!='PASS' AND (other.grant_once=1 OR other.captain_pending=1))
  AND NOT EXISTS (
      SELECT 1 FROM issue_workspaces link JOIN sessions other ON other.workspace_id=link.workspace_id
      JOIN execution_processes p ON p.session_id=other.id
      WHERE link.issue_id=f.issue AND p.status='running' AND p.dropped=0
  );

-- Prior evidence is for display and audit only. Preflight reads only the
-- active finding's receipt, never a snapshot from a different scope.
CREATE TABLE remediation_scope_history (
    issue BLOB NOT NULL,
    code TEXT NOT NULL,
    version INTEGER NOT NULL,
    evidence TEXT NOT NULL,
    offline_setup TEXT NOT NULL,
    PRIMARY KEY(issue,code,version),
    FOREIGN KEY(issue,code) REFERENCES remediation_findings(issue,code) ON DELETE CASCADE
);
