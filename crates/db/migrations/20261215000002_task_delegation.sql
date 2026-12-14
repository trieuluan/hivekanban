-- Only the Owner composer creates delegations. Never backfill from card text.
CREATE TABLE task_delegations (
 id BLOB PRIMARY KEY NOT NULL,
 issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 owner_session BLOB NOT NULL,
 goal TEXT NOT NULL CHECK(goal IN ('schema','staging_test','demo_test')),
 binding TEXT,
 created INTEGER NOT NULL DEFAULT(unixepoch()),
 ended INTEGER,
 evidence TEXT CHECK(evidence IS NULL OR json_valid(evidence)),
 result TEXT CHECK(result IN ('running','observed','passed','failed')),
 CHECK(goal='schema' OR binding IS NOT NULL)
);
CREATE UNIQUE INDEX active_task_goal ON task_delegations(issue) WHERE ended IS NULL;
CREATE VIEW active_task_goals AS
 SELECT d.* FROM task_delegations d JOIN issues i ON i.id=d.issue AND i.project_id=d.project
 JOIN project_statuses p ON p.id=i.status_id AND p.project_id=d.project
 WHERE d.ended IS NULL AND NOT p.hidden AND NOT p.is_terminal
 AND NOT EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue=d.issue AND f.paused=1);
CREATE TRIGGER end_task_goal AFTER UPDATE OF status_id,project_id ON issues
WHEN OLD.project_id<>NEW.project_id OR NOT EXISTS (
 SELECT 1 FROM project_statuses WHERE id=NEW.status_id AND project_id=NEW.project_id AND hidden=0 AND is_terminal=0)
BEGIN
 UPDATE task_delegations SET ended=unixepoch() WHERE issue=NEW.id AND ended IS NULL;
END;
CREATE TRIGGER end_hidden_goals AFTER UPDATE OF hidden,is_terminal ON project_statuses
WHEN NEW.hidden OR NEW.is_terminal
BEGIN
 UPDATE task_delegations SET ended=unixepoch() WHERE ended IS NULL AND issue IN (SELECT id FROM issues WHERE status_id=NEW.id);
END;
CREATE TRIGGER stop_task_goal AFTER UPDATE OF paused ON remediation_findings WHEN NEW.paused
BEGIN
 UPDATE task_delegations SET ended=unixepoch() WHERE issue=NEW.issue AND ended IS NULL;
END;

CREATE VIEW runnable_task_goals AS
 SELECT d.*,s.id AS crew FROM active_task_goals d
 JOIN issue_workspaces iw ON iw.issue_id=d.issue JOIN workspaces w ON w.id=iw.workspace_id
 JOIN sessions s ON s.workspace_id=w.id
 WHERE w.archived=0 AND coalesce(w.kind,'') NOT IN ('orchestrator','recurrent')
 AND (SELECT count(*) FROM issue_workspaces WHERE workspace_id=w.id)=1
 AND NOT EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue=d.issue AND f.kind!='PASS');

-- Keep provenance on receipts. A revoked claim cannot settle as observed.
ALTER TABLE captain_inspections ADD COLUMN task_goal BLOB REFERENCES task_delegations(id) ON DELETE SET NULL;
CREATE TRIGGER end_task_goal_insert AFTER INSERT ON remediation_findings WHEN NEW.paused
BEGIN
 UPDATE task_delegations SET ended=unixepoch() WHERE issue=NEW.issue AND ended IS NULL;
END;
