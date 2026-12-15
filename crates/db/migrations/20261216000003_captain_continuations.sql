-- Link a delivery to its actual Captain process, without granting any capability.
ALTER TABLE captain_reviews ADD COLUMN review_execution BLOB;
CREATE TRIGGER captain_review_superseded AFTER UPDATE OF receipt ON captain_reviews
WHEN NEW.receipt<>OLD.receipt AND NEW.review_execution IS NOT NULL
BEGIN
 UPDATE captain_reviews SET review_execution=NULL
 WHERE issue=NEW.issue AND reason=NEW.reason AND source=NEW.source;
END;

-- A workspace by itself is not an assignment. Keep the watchdog until Crew starts.
DROP TRIGGER captain_assignment_received;
CREATE TRIGGER captain_assignment_started AFTER INSERT ON execution_processes
WHEN NEW.run_reason='codingagent' AND NEW.dropped=0
BEGIN
 DELETE FROM captain_reviews WHERE reason='unassigned' AND source IN (
 SELECT l.issue_id FROM issue_workspaces l JOIN sessions s ON s.workspace_id=l.workspace_id WHERE s.id=NEW.session_id);
END;

-- Reassess matching completed local runs once on upgrade. Never replay the job.
INSERT INTO captain_reviews(issue,source,reason)
SELECT p.id,c.id,'child' FROM issues p JOIN issues c ON c.parent_issue_id=p.id AND c.project_id=p.project_id
 JOIN project_statuses ps ON ps.id=p.status_id AND NOT ps.hidden AND NOT ps.is_terminal
 JOIN project_statuses cs ON cs.id=c.status_id AND NOT cs.hidden AND NOT cs.is_terminal
 JOIN plan_runs t ON t.rowid=(SELECT max(h.rowid) FROM plan_runs h WHERE h.issue=c.id)
WHERE t.parent=p.id AND t.project=p.project_id AND t.state IN ('verified','failed','interrupted')
 AND t.approved_plan=json_extract(c.extension_metadata,'$.plan_workflow')
 AND t.revision=json_extract(p.extension_metadata,'$.task_origin.revision')
ON CONFLICT(issue,reason,source) DO UPDATE SET notices=0,receipt=randomblob(16),due=unixepoch()
WHERE captain_reviews.notices>=2;

CREATE VIEW captain_review_ready AS
SELECT r.*,r.rowid AS seq,i.project_id, i.simple_id AS card,
        ep.status AS turn_status,
        CASE WHEN r.reason='child' THEN (
          SELECT t.state FROM plan_runs t JOIN issues c ON c.id=t.issue
          WHERE t.parent=i.id AND t.project=i.project_id AND t.issue=r.source
            AND t.approved_plan=json_extract(c.extension_metadata,'$.plan_workflow')
            AND t.revision=json_extract(i.extension_metadata,'$.task_origin.revision')
            ORDER BY t.rowid DESC LIMIT 1)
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

-- Only explicit project loop starts create intent. Legacy sessions may have
-- been stopped intentionally and must not be inferred from process history.
CREATE TABLE captain_loop_intent(
 workspace BLOB PRIMARY KEY NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
 project BLOB NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
 generation BLOB NOT NULL,
 executor TEXT NOT NULL,
 body TEXT NOT NULL
);
CREATE TRIGGER captain_retire_loop AFTER UPDATE OF archived,kind,captain_project_id ON workspaces
WHEN NEW.archived OR NEW.kind IS NOT 'orchestrator' OR OLD.captain_project_id IS NOT NEW.captain_project_id
BEGIN
 DELETE FROM captain_loop_intent WHERE workspace=NEW.id;
END;
