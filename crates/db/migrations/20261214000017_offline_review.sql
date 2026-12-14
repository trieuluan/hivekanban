-- A wake condition never authorizes a Crew turn. Older untyped waits stay parked.
DROP VIEW remediation_renewable;
CREATE VIEW remediation_renewable AS
SELECT f.issue, f.code, f.version, f.grant_session, r.execution
FROM remediation_findings f
JOIN remediation_runs r ON r.issue=f.issue AND r.code=f.code AND r.finding_version=f.version
JOIN execution_processes e ON e.id=r.execution AND e.session_id=f.grant_session
JOIN sessions s ON s.id=e.session_id
JOIN workspaces w ON w.id=s.workspace_id AND w.archived=0
JOIN issue_workspaces iw ON iw.workspace_id=w.id AND iw.issue_id=f.issue
JOIN issues i ON i.id=f.issue
JOIN project_statuses ps ON ps.id=i.status_id AND ps.is_terminal=0 AND ps.hidden=0
WHERE f.kind='EXTERNAL_LIMIT' AND f.strategy='investigation_blocked'
  AND f.decision LIKE 'resume: %' AND f.grant_once=0 AND f.paused=0
  AND f.captain_pending=0 AND f.local_remaining IS NULL AND f.retry_at IS NULL
  AND f.recovery=0 AND f.restore_plan=''
  AND json_extract(CASE WHEN json_valid(f.resolution) THEN f.resolution END,'$.cause') IN ('setup','isolation')
  AND json_extract(CASE WHEN json_valid(f.resolution) THEN f.resolution END,'$.offline_review.blob') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM remediation_runs prior WHERE prior.issue=f.issue AND prior.code=f.code
      AND json_extract(prior.renewal_resolution,'$.offline_review.blob') =
          json_extract(CASE WHEN json_valid(f.resolution) THEN f.resolution END,'$.offline_review.blob')
  )
  AND r.review_session=f.grant_session AND r.reserved_grant=1
  AND r.local_outcome IS NULL AND e.status='completed' AND e.dropped=0
  AND NOT EXISTS (
    SELECT 1 FROM remediation_findings other WHERE other.issue=f.issue
      AND other.kind!='PASS' AND (other.grant_once=1 OR other.captain_pending=1)
  )
  AND (SELECT count(*) FROM remediation_activity a WHERE a.issue=f.issue)=1
  AND NOT EXISTS (
    SELECT 1 FROM issue_workspaces link
    JOIN sessions other ON other.workspace_id=link.workspace_id
    JOIN execution_processes p ON p.session_id=other.id
    WHERE link.issue_id=f.issue AND p.status='running' AND p.dropped=0
  );
