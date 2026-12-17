-- Two-stage Plan-First review: wake Captain when any card (standalone or child)
-- enters `captain_review`, and retire the notice once it leaves `captain_review`.

CREATE TRIGGER captain_issue_plan_review AFTER UPDATE OF extension_metadata ON issues
WHEN json_extract(CASE WHEN json_valid(NEW.extension_metadata) THEN NEW.extension_metadata END,'$.plan_workflow.status')='captain_review'
 AND (
   json_extract(CASE WHEN json_valid(OLD.extension_metadata) THEN OLD.extension_metadata END,'$.plan_workflow.status') IS NOT 'captain_review'
   OR json_extract(CASE WHEN json_valid(NEW.extension_metadata) THEN NEW.extension_metadata END,'$.plan_workflow.snapshot.revision')
     IS NOT json_extract(CASE WHEN json_valid(OLD.extension_metadata) THEN OLD.extension_metadata END,'$.plan_workflow.snapshot.revision')
 )
BEGIN
  INSERT INTO captain_reviews(issue,source,reason)
  VALUES (NEW.id,NEW.id,'plan')
  ON CONFLICT(issue,reason,source) DO UPDATE SET
    notices=0,
    receipt=randomblob(16),
    due=unixepoch(),
    review_execution=NULL,
    outcome=NULL,
    summary=NULL;
END;

CREATE TRIGGER captain_issue_plan_review_done AFTER UPDATE OF extension_metadata ON issues
WHEN json_extract(CASE WHEN json_valid(OLD.extension_metadata) THEN OLD.extension_metadata END,'$.plan_workflow.status')='captain_review'
 AND json_extract(CASE WHEN json_valid(NEW.extension_metadata) THEN NEW.extension_metadata END,'$.plan_workflow.status') IS NOT 'captain_review'
BEGIN
  DELETE FROM captain_reviews WHERE issue=NEW.id AND reason='plan';
END;

DROP VIEW captain_review_state;
DROP VIEW captain_review_ready;

CREATE VIEW captain_review_ready AS
SELECT r.*,r.rowid AS seq,i.project_id, i.simple_id AS card,
        ep.status AS turn_status,
        (SELECT e.result FROM execution_evidence e WHERE e.project=i.project_id AND e.issue=i.id
        AND (e.child=r.source OR r.reason='crew') ORDER BY e.recorded_at DESC,e.rowid DESC LIMIT 1) AS evidence
      FROM captain_reviews r LEFT JOIN execution_processes ep ON ep.id=r.review_execution JOIN issues i ON i.id=r.issue
      JOIN project_statuses ps ON ps.id=i.status_id AND ps.is_terminal=0 AND ps.hidden=0
      WHERE ps.project_id=i.project_id
      AND NOT EXISTS(SELECT 1 FROM remediation_findings f WHERE f.kind!='PASS' AND f.paused AND
        (f.issue=i.id OR (r.reason IN ('child','unassigned') AND f.issue=r.source)))
      AND NOT EXISTS(SELECT 1 FROM issue_workspaces l JOIN sessions ss ON ss.workspace_id=l.workspace_id
        JOIN session_wakeups sw ON sw.session_id=ss.id AND sw.status='pending' WHERE l.issue_id=i.id)
      AND (r.reason='plan' OR NOT EXISTS(SELECT 1 FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id
        JOIN execution_processes e ON e.session_id=s.id WHERE iw.issue_id=i.id AND e.dropped=0
        AND e.run_reason='codingagent' AND e.status='running'))
      AND ((r.reason='unassigned' AND EXISTS(SELECT 1 FROM issues c JOIN project_statuses st ON st.id=c.status_id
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
        SELECT 1 FROM issue_relationships rel WHERE rel.issue_id=d.id AND rel.related_issue_id=i.id AND rel.relationship_type='blocking'))))
      OR (r.reason='plan' AND r.source=i.id AND json_extract(CASE WHEN json_valid(i.extension_metadata) THEN i.extension_metadata END,'$.plan_workflow.status')='captain_review'));

CREATE VIEW captain_review_state AS
 SELECT a.*,
 CASE
   WHEN outcome IS NOT NULL THEN outcome
   WHEN turn_status='running' THEN 'reviewing'
   WHEN turn_status='killed' THEN 'stopped'
   WHEN turn_status='completed' AND reason='child' AND EXISTS(
     SELECT 1 FROM issues c WHERE c.id=a.source AND
     json_extract(CASE WHEN json_valid(c.extension_metadata) THEN c.extension_metadata END,'$.plan_workflow.status')='awaiting_approval') THEN 'awaiting_plan'
   WHEN notices>=2 AND turn_status='failed' THEN 'turn_failed'
   WHEN notices>=2 THEN 'unconfirmed'
   WHEN due<=unixepoch()-300 THEN 'overdue'
   WHEN notices=1 THEN 'recheck'
   ELSE 'queued'
 END AS progress
 FROM captain_review_ready a
 WHERE NOT EXISTS(SELECT 1 FROM execution_holds h WHERE h.issue IN (a.issue,a.source));
