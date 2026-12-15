-- Retire the project-specific runner only when its responsibilities are settled.
-- Never start another operation to resolve an ambiguous result during migration.
CREATE TABLE execution_holds (
 token BLOB NOT NULL UNIQUE DEFAULT (randomblob(16)), issue BLOB NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(issue,reason)
);
CREATE TEMP TABLE handoff_check (
 remaining INTEGER CONSTRAINT finish_pending_runs_and_cleanup_before_upgrade CHECK(remaining=0)
);
INSERT INTO handoff_check SELECT
 (SELECT count(*) FROM demo_runs WHERE phase NOT IN ('verified','failed')) +
 (SELECT count(*) FROM plan_runs WHERE state='running') +
 (SELECT count(*) FROM isolated_cleanup);
DROP TABLE handoff_check;

CREATE TABLE execution_evidence (
 run BLOB PRIMARY KEY NOT NULL, project BLOB NOT NULL, issue BLOB NOT NULL,
 child BLOB, revision TEXT NOT NULL, result TEXT NOT NULL, recorded_at INTEGER NOT NULL
);
CREATE INDEX execution_evidence_project ON execution_evidence(project,issue,recorded_at);
INSERT INTO execution_evidence
 SELECT id,project,coalesce(parent,issue),issue,revision,state,started FROM plan_runs;
INSERT INTO execution_evidence
 SELECT d.id,d.project,d.issue,t.issue,d.revision,
 CASE WHEN v.id IS NOT NULL THEN 'verified' WHEN d.phase='failed' THEN 'failed' ELSE 'historical' END,d.started
 FROM demo_runs d LEFT JOIN plan_runs t ON t.id=d.target
 LEFT JOIN verified_demo_receipts v ON v.id=d.id;
-- A previously limited assignment must not silently turn into a normal shell session.
INSERT OR IGNORE INTO execution_holds(issue,reason) SELECT issue,'legacy_assignment' FROM active_task_goals;
INSERT OR IGNORE INTO execution_holds(issue,reason) SELECT issue,'legacy_assignment' FROM remediation_findings
 WHERE paused=0 AND kind!='PASS' AND (grant_once OR local_remaining IS NOT NULL OR inspection_plan IS NOT NULL);
INSERT OR IGNORE INTO execution_holds(issue,reason) SELECT issue,'owner_pause' FROM remediation_findings WHERE paused AND kind!='PASS';
DROP VIEW captain_review_state;
DROP TRIGGER demo_review_pin;
DROP TRIGGER demo_settled;
DROP TRIGGER demo_result;
DROP VIEW verified_demo_receipts;
DROP VIEW demo_review_candidates;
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
      AND NOT EXISTS(SELECT 1 FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id
        JOIN execution_processes e ON e.session_id=s.id WHERE iw.issue_id=i.id AND e.dropped=0
        AND e.run_reason='codingagent' AND e.status='running')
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
        SELECT 1 FROM issue_relationships rel WHERE rel.issue_id=d.id AND rel.related_issue_id=i.id AND rel.relationship_type='blocking')))));

CREATE VIEW captain_review_state AS
 SELECT a.*,
 CASE
   WHEN turn_status='running' THEN 'reviewing'
   WHEN turn_status='killed' THEN 'stopped'
   WHEN turn_status='completed' AND reason='child' AND EXISTS(
     SELECT 1 FROM issues c WHERE c.id=a.source AND
     json_extract(CASE WHEN json_valid(c.extension_metadata) THEN c.extension_metadata END,'$.plan_workflow.status')='awaiting_approval') THEN 'awaiting_plan'
   WHEN notices>=2 AND turn_status='failed' THEN 'turn_failed'
   WHEN notices>=2 THEN 'stalled'
   WHEN due<=unixepoch()-300 THEN 'overdue'
   WHEN notices=1 THEN 'recheck'
   ELSE 'queued'
 END AS progress
 FROM captain_review_ready a
 WHERE NOT EXISTS(SELECT 1 FROM execution_holds h WHERE h.issue IN (a.issue,a.source));
