-- Captain has no issue-bound hive_runs row. Keep its reviews out of Crew
-- skill learning. A completed process alone supplies no quality signal.
CREATE TABLE hive_captain_feedback (
 execution BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 request TEXT NOT NULL REFERENCES hive_receipts(request) ON DELETE CASCADE,
 revision INTEGER NOT NULL DEFAULT 1,
 feedback_revision INTEGER,
 attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE VIEW hive_captain_target AS
 SELECT e.id execution,w.captain_project_id project,r.request,
 EXISTS(SELECT 1 FROM captain_acceptances a JOIN issues i ON i.id=a.issue
        WHERE a.turn=e.id AND a.captain=w.id AND i.project_id=w.captain_project_id
          AND a.execution!=e.id AND unixepoch(i.completed_at)=a.accepted_at) accepted
 FROM execution_processes e JOIN sessions s ON s.id=e.session_id
 JOIN workspaces w ON w.id=s.workspace_id JOIN hive_learning l ON l.project=w.captain_project_id
 JOIN hive_feedback_target r ON r.execution=e.id
 WHERE w.kind='orchestrator' AND w.archived=0 AND e.dropped=0 AND e.status='completed'
 AND l.enabled=1 AND l.sharing=1;
CREATE TRIGGER hive_captain_complete AFTER UPDATE OF status ON execution_processes
WHEN NEW.status='completed' AND OLD.status='running'
BEGIN
 INSERT OR IGNORE INTO hive_captain_feedback(execution,project,request)
 SELECT execution,project,request FROM hive_captain_target WHERE execution=NEW.id;
END;
-- A review may be accepted after completion or later reopened.
CREATE INDEX hive_acceptance_turn ON captain_acceptances(turn);
CREATE TRIGGER hive_review_changed AFTER UPDATE OF completed_at ON issues
WHEN NEW.completed_at IS NOT OLD.completed_at
BEGIN
 UPDATE hive_captain_feedback SET revision=revision+1,attempts=0,due=unixepoch()
 WHERE execution IN (SELECT turn FROM captain_acceptances WHERE issue=NEW.id);
END;
CREATE TRIGGER hive_captain_unshare AFTER UPDATE OF sharing,enabled ON hive_learning
WHEN NEW.sharing=0 OR NEW.enabled=0
BEGIN
 DELETE FROM hive_receipts WHERE execution IN (
 SELECT e.id FROM execution_processes e JOIN sessions s ON s.id=e.session_id
 JOIN workspaces w ON w.id=s.workspace_id WHERE w.kind='orchestrator' AND w.captain_project_id=NEW.project);
END;
CREATE VIEW hive_pending_feedback AS
 SELECT o.execution,o.request,o.revision,h.verdict,h.evidence,h.project,o.due,'crew' role
 FROM hive_outbox o JOIN hive_runs h ON h.execution=o.execution AND h.revision=o.revision
 UNION ALL
 SELECT c.execution,c.request,c.revision,
 CASE WHEN t.accepted THEN 'pass' ELSE 'unknown' END,
 CASE WHEN t.accepted THEN 'acceptance' ELSE 'completion' END,c.project,c.due,'captain'
 FROM hive_captain_feedback c JOIN hive_captain_target t USING(execution,project,request)
 WHERE c.feedback_revision IS NOT c.revision;
