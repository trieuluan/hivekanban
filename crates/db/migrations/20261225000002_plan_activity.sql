-- Requests and observed outcomes are independent. A kill alone cannot identify its caller.
CREATE TABLE plan_activity (
    id INTEGER PRIMARY KEY,
    issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    execution BLOB NOT NULL,
    action TEXT NOT NULL,
    actor TEXT NOT NULL,
    reason TEXT NOT NULL,
    occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX plan_activity_recent ON plan_activity(issue,id DESC);

CREATE TRIGGER plan_activity_terminal AFTER UPDATE OF status ON execution_processes
WHEN OLD.status='running' AND NEW.status IN ('killed','failed')
 AND NEW.run_reason='codingagent' AND NEW.dropped=0
BEGIN
    INSERT INTO plan_activity(issue,execution,action,actor,reason)
    SELECT i.id, NEW.id, NEW.status, 'system', 'process_status'
    FROM sessions s JOIN issue_workspaces l ON l.workspace_id=s.workspace_id
    JOIN issues i ON i.id=l.issue_id
    WHERE s.id=NEW.session_id AND i.completed_at IS NULL
      AND json_extract(CASE WHEN json_valid(i.extension_metadata) THEN i.extension_metadata END,'$.plan_workflow.enabled')=1
      AND json_extract(CASE WHEN json_valid(i.extension_metadata) THEN i.extension_metadata END,'$.plan_workflow.status')='planning';
END;
