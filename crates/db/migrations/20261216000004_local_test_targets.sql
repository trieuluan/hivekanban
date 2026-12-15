-- Old SSH grants cannot authorize disposable databases.
UPDATE task_delegations SET ended=unixepoch() WHERE goal='demo_test' AND ended IS NULL;

-- Historical evidence only. Never expose a connection or a reusable grant.
-- Pick the latest attempt BEFORE applying eligibility checks.
CREATE VIEW current_plan_targets AS
SELECT t.* FROM plan_runs t
JOIN issues c ON c.id=t.issue AND c.project_id=t.project AND c.parent_issue_id=t.parent
JOIN project_statuses st ON st.id=c.status_id AND st.project_id=c.project_id
JOIN issues p ON p.id=t.parent AND p.project_id=t.project
JOIN sessions s ON s.id=t.crew
JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id AND iw.issue_id=c.id
JOIN workspace_repos wr ON wr.workspace_id=s.workspace_id
JOIN project_repos pr ON pr.project_id=t.project AND pr.repo_id=wr.repo_id
WHERE t.rowid=(SELECT max(h.rowid) FROM plan_runs h WHERE h.issue=t.issue)
  AND NOT st.hidden AND (NOT st.is_terminal OR lower(trim(st.name))='done')
  AND (SELECT count(*) FROM issue_workspaces WHERE workspace_id=s.workspace_id)=1
  AND (SELECT count(*) FROM workspace_repos WHERE workspace_id=s.workspace_id)=1
  AND json_extract(c.extension_metadata,'$.plan_workflow.status')='approved'
  AND json_type(c.extension_metadata,'$.plan_workflow.enabled')='true'
  AND t.approved_plan=json_extract(c.extension_metadata,'$.plan_workflow')
  AND json_extract(p.extension_metadata,'$.task_origin.mode')='verification'
  AND t.revision=json_extract(p.extension_metadata,'$.task_origin.revision')
  AND replace(json_extract(p.extension_metadata,'$.task_origin.repo_id'),'-','')=lower(hex(wr.repo_id))
  AND (t.state<>'verified' OR (t.postgres_image IS NOT NULL
       AND NOT EXISTS(SELECT 1 FROM isolated_cleanup x WHERE x.id=t.id)));

DROP VIEW captain_review_state;
DROP VIEW captain_review_ready;
CREATE VIEW captain_review_ready AS
SELECT r.*,r.rowid AS seq,i.project_id, i.simple_id AS card,
        ep.status AS turn_status,
        CASE WHEN r.reason IN ('child','dependency') THEN (
          SELECT t.state FROM current_plan_targets t
          WHERE t.parent=i.id AND t.project=i.project_id AND t.issue=r.source)
        END AS evidence,
        (SELECT g.goal FROM active_task_goals g WHERE g.issue=i.id LIMIT 1) AS goal
      FROM captain_reviews r LEFT JOIN execution_processes ep ON ep.id=r.review_execution JOIN issues i ON i.id=r.issue
      JOIN project_statuses ps ON ps.id=i.status_id AND ps.is_terminal=0 AND ps.hidden=0
      WHERE ps.project_id=i.project_id
      AND NOT EXISTS(SELECT 1 FROM plan_runs t WHERE (t.issue=i.id OR t.parent=i.id)
          AND t.state='running' AND t.started>=unixepoch()-420)
      AND NOT EXISTS(SELECT 1 FROM remediation_activity a WHERE a.issue=i.id)
      AND NOT EXISTS(SELECT 1 FROM captain_inspections a WHERE a.issue=i.id AND a.state='running' AND a.started>unixepoch()-60)
      AND NOT EXISTS(SELECT 1 FROM remediation_findings f WHERE r.reason IN ('child','unassigned')
          AND f.issue=r.source AND f.kind!='PASS' AND f.paused)
      AND NOT EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue=i.id AND f.kind!='PASS' AND
          (f.paused OR r.reason='crew' OR f.retry_at IS NOT NULL OR json_extract(CASE WHEN json_valid(f.inspection_plan) THEN f.inspection_plan END,'$.version')=f.version))
      AND NOT EXISTS(SELECT 1 FROM issue_workspaces l JOIN sessions ss ON ss.workspace_id=l.workspace_id
        JOIN session_wakeups sw ON sw.session_id=ss.id AND sw.status='pending' WHERE l.issue_id=i.id)
      AND NOT EXISTS(SELECT 1 FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id
        JOIN execution_processes e ON e.session_id=s.id WHERE iw.issue_id=i.id AND e.dropped=0
        AND e.run_reason='codingagent' AND e.status='running')
      AND ((r.reason='obstacle' AND EXISTS(SELECT 1 FROM captain_unresolved_setup u
          JOIN sessions s ON s.id=u.source JOIN workspaces w ON w.id=s.workspace_id AND w.archived=0
          JOIN issue_workspaces l ON l.workspace_id=w.id AND l.issue_id=i.id
          WHERE u.issue=i.id AND u.source=r.source)
          AND NOT EXISTS(SELECT 1 FROM issues c JOIN project_statuses st ON st.id=c.status_id
            WHERE c.parent_issue_id=i.id AND st.is_terminal=0)
          AND NOT EXISTS(SELECT 1 FROM captain_reviews d WHERE d.issue=i.id AND d.reason='dependency' AND d.notices<2))
      OR (r.reason='unassigned' AND EXISTS(SELECT 1 FROM issues c JOIN project_statuses st ON st.id=c.status_id
          WHERE c.parent_issue_id=i.id AND c.project_id=i.project_id AND c.id=r.source AND st.is_terminal=0 AND st.hidden=0
          AND NOT EXISTS(SELECT 1 FROM issue_workspaces l JOIN sessions s ON s.workspace_id=l.workspace_id
              WHERE l.issue_id=c.id AND (EXISTS(SELECT 1 FROM execution_processes e WHERE e.session_id=s.id AND e.run_reason='codingagent' AND e.dropped=0)
              OR EXISTS(SELECT 1 FROM session_wakeups sw WHERE sw.session_id=s.id AND sw.status='pending')))))
      OR (r.reason='child' AND EXISTS(SELECT 1 FROM issues c JOIN project_statuses st ON st.id=c.status_id
          WHERE c.id=r.source AND c.parent_issue_id=i.id AND c.project_id=i.project_id AND st.is_terminal=0 AND st.hidden=0
          AND NOT EXISTS(SELECT 1 FROM issue_workspaces l JOIN sessions s ON s.workspace_id=l.workspace_id
            WHERE l.issue_id=c.id AND (EXISTS(SELECT 1 FROM session_wakeups sw WHERE sw.session_id=s.id AND sw.status='pending')
            OR EXISTS(SELECT 1 FROM execution_processes e WHERE e.session_id=s.id AND e.status='running' AND e.dropped=0 AND e.run_reason='codingagent')))))
      OR (r.reason='crew' AND EXISTS(
        SELECT 1 FROM sessions s JOIN workspaces w ON w.id=s.workspace_id AND w.archived=0
        JOIN issue_workspaces iw ON iw.workspace_id=w.id AND iw.issue_id=i.id
        WHERE s.id=r.source AND NOT EXISTS(SELECT 1 FROM session_wakeups sw WHERE sw.session_id=s.id AND sw.status='pending')
          AND (SELECT e.status FROM execution_processes e WHERE e.session_id=s.id AND e.dropped=0
            AND e.run_reason='codingagent' ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1) IN ('completed','failed')))
      OR (r.reason='dependency' AND EXISTS(
        SELECT 1 FROM issues d JOIN project_statuses dp ON dp.id=d.status_id AND dp.is_terminal=1
        WHERE d.id=r.source AND d.project_id=i.project_id AND (d.parent_issue_id=i.id OR EXISTS(
        SELECT 1 FROM issue_relationships rel WHERE rel.issue_id=d.id AND rel.related_issue_id=i.id AND rel.relationship_type='blocking')))));

-- A launch leases a review. Reassess only while the original evidence is
-- still actionable. New receipts invalidate both the lease and the outcome.
CREATE VIEW captain_review_state AS
 SELECT a.*,
 CASE
   WHEN turn_status='running' THEN 'reviewing'
   WHEN turn_status='killed' THEN 'stopped'
   WHEN turn_status='completed' AND evidence='verified' AND goal='schema'
     AND EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue=a.issue AND f.strategy='preflight_blocked' AND f.kind!='PASS')
     THEN 'schema_only'
   WHEN turn_status='completed' AND reason='child' AND EXISTS(
     SELECT 1 FROM issues c WHERE c.id=a.source AND
     json_extract(c.extension_metadata,'$.plan_workflow.status')='awaiting_approval') THEN 'awaiting_plan'
   WHEN notices>=2 AND turn_status='failed' THEN 'turn_failed'
   WHEN notices>=2 THEN 'stalled'
   WHEN due<=unixepoch()-300 THEN 'overdue'
   WHEN notices=1 THEN 'recheck'
   ELSE 'queued'
 END AS progress
 FROM captain_review_ready a;
