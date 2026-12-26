-- Existing recorded executions can be replayed without enabling future learning.
CREATE VIEW hive_replay_sources AS
 SELECT DISTINCT i.project_id AS project, i.id AS issue, i.simple_id AS card,
        i.title, e.id AS execution, e.created_at AS recorded, s.repo_id AS repo,
        s.before_head_commit AS baseline, s.after_head_commit AS result
 FROM execution_process_repo_states s
 JOIN execution_processes e ON e.id=s.execution_process_id
 JOIN sessions t ON t.id=e.session_id
 JOIN issue_workspaces iw ON iw.workspace_id=t.workspace_id
 JOIN issues i ON i.id=iw.issue_id
 JOIN project_repos pr ON pr.project_id=i.project_id AND pr.repo_id=s.repo_id
 WHERE e.run_reason='codingagent' AND e.status='completed' AND e.dropped=0
   AND length(s.before_head_commit)=40 AND length(s.after_head_commit)=40
   AND s.before_head_commit<>s.after_head_commit;

CREATE TABLE hive_replays (
 id BLOB PRIMARY KEY NOT NULL,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 repo BLOB NOT NULL REFERENCES repos(id) ON DELETE CASCADE,
 execution BLOB REFERENCES execution_processes(id) ON DELETE CASCADE,
 change_id BLOB REFERENCES hive_changes(id) ON DELETE CASCADE,
 report TEXT NOT NULL,
 created TEXT NOT NULL DEFAULT (datetime('now','subsec'))
);
CREATE INDEX hive_replay_history ON hive_replays(project,created DESC);
CREATE TRIGGER hive_invalidate_replay AFTER UPDATE OF content ON hive_changes
WHEN NEW.content<>OLD.content BEGIN
 DELETE FROM hive_replays WHERE change_id=NEW.id;
END;
