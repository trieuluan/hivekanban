-- No transcript, prompt or provider credentials are copied into the evidence log.
CREATE TABLE hive_learning (
 project BLOB PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 enabled INTEGER NOT NULL DEFAULT 0,
 sharing INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE hive_runs (
 execution BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
 issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 executor TEXT NOT NULL, status TEXT NOT NULL, recorded TEXT NOT NULL,
 verdict TEXT NOT NULL DEFAULT 'unknown' CHECK(verdict IN ('unknown','pass','fail')),
 check_kind TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT 'owner',
 revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX hive_runs_scope ON hive_runs(project,recorded);
CREATE TRIGGER hive_capture AFTER UPDATE OF status ON execution_processes
WHEN NEW.run_reason='codingagent' AND NEW.status IN ('completed','failed') AND NEW.dropped=0
 AND OLD.status='running' AND EXISTS(SELECT 1 FROM hive_learning WHERE enabled=1)
BEGIN
 INSERT OR IGNORE INTO hive_runs(execution,issue,project,executor,status,recorded)
 SELECT NEW.id,i.id,i.project_id,COALESCE(s.executor,'unknown'),NEW.status,datetime('now','subsec')
 FROM sessions s JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id
 JOIN issues i ON i.id=iw.issue_id JOIN hive_learning l ON l.project=i.project_id
 WHERE s.id=NEW.session_id AND l.enabled=1;
END;

CREATE TABLE hive_changes (
 id BLOB PRIMARY KEY, project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('overlay','prompt','setup','cleanup','dev','skill')),
 target TEXT NOT NULL, base TEXT NOT NULL, content TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','active','disabled','rejected','reverted')),
 basis TEXT NOT NULL DEFAULT '', created TEXT NOT NULL DEFAULT (datetime('now','subsec')),
 updated TEXT NOT NULL DEFAULT (datetime('now','subsec'))
);
CREATE UNIQUE INDEX hive_active_target ON hive_changes(project,kind,target) WHERE state IN ('active','disabled') AND kind IN ('overlay','skill');
CREATE TABLE hive_history (
 seq INTEGER PRIMARY KEY, change_id BLOB NOT NULL REFERENCES hive_changes(id) ON DELETE CASCADE,
 state TEXT NOT NULL, recorded TEXT NOT NULL DEFAULT (datetime('now','subsec'))
);
CREATE TRIGGER hive_history_record AFTER UPDATE OF state ON hive_changes BEGIN
 INSERT INTO hive_history(change_id,state) VALUES(NEW.id,NEW.state);
END;
CREATE TABLE hive_notes (
 project BLOB REFERENCES projects(id) ON DELETE CASCADE, check_kind TEXT NOT NULL,
 memory BLOB REFERENCES project_memories(id) ON DELETE SET NULL,
 PRIMARY KEY(project,check_kind)
);
-- A note loses authority immediately when an independent source disappears.
CREATE VIEW hive_verified AS SELECT project,check_kind FROM hive_runs
 WHERE check_kind!='' GROUP BY project,check_kind
 HAVING COUNT(DISTINCT CASE WHEN verdict='pass' THEN issue END)>=2 AND SUM(verdict='fail')=0;
CREATE TRIGGER hive_revoke_delete AFTER DELETE ON hive_runs BEGIN
 DELETE FROM project_memories WHERE id IN (SELECT memory FROM hive_notes n
 WHERE n.project=OLD.project AND n.check_kind=OLD.check_kind AND NOT EXISTS
 (SELECT 1 FROM hive_verified v WHERE v.project=n.project AND v.check_kind=n.check_kind))
 AND source='distilled';
END;
CREATE TRIGGER hive_revoke_edit AFTER UPDATE OF verdict,check_kind ON hive_runs BEGIN
 DELETE FROM project_memories WHERE id IN (SELECT memory FROM hive_notes n
 WHERE n.project=NEW.project AND NOT EXISTS
 (SELECT 1 FROM hive_verified v WHERE v.project=n.project AND v.check_kind=n.check_kind))
 AND source='distilled';
END;
CREATE TABLE hive_receipts (
 execution BLOB NOT NULL REFERENCES execution_processes(id) ON DELETE CASCADE,
 request TEXT PRIMARY KEY, model TEXT NOT NULL, port INTEGER NOT NULL,
 created INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE INDEX hive_receipt_run ON hive_receipts(execution);
CREATE TABLE hive_outbox (
 execution BLOB PRIMARY KEY REFERENCES hive_runs(execution) ON DELETE CASCADE,
 request TEXT NOT NULL REFERENCES hive_receipts(request) ON DELETE CASCADE,
 revision INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TRIGGER hive_queue AFTER UPDATE OF verdict,check_kind ON hive_runs
WHEN EXISTS(SELECT 1 FROM hive_learning WHERE project=NEW.project AND sharing=1)
BEGIN
 INSERT INTO hive_outbox(execution, request, revision)
 SELECT NEW.execution, MIN(request), NEW.revision FROM hive_receipts
 WHERE execution=NEW.execution GROUP BY execution HAVING count(*)=1
 ON CONFLICT(execution) DO UPDATE SET revision=excluded.revision,attempts=0,due=unixepoch();
END;
CREATE TRIGGER hive_unshare AFTER UPDATE OF sharing,enabled ON hive_learning
WHEN NEW.sharing=0 OR NEW.enabled=0
BEGIN
 DELETE FROM hive_receipts WHERE execution IN (SELECT execution FROM hive_runs WHERE project=NEW.project);
END;
CREATE TRIGGER hive_drop AFTER UPDATE OF dropped ON execution_processes WHEN NEW.dropped=1
BEGIN
 DELETE FROM hive_runs WHERE execution=NEW.id;
 DELETE FROM hive_receipts WHERE execution=NEW.id;
END;

-- Corrections invalidate pending suggestions, leaving approved changes under Owner control.
CREATE TRIGGER hive_retire_suggestion AFTER UPDATE OF verdict,check_kind ON hive_runs
WHEN OLD.verdict='fail' AND (NEW.verdict!='fail' OR OLD.check_kind!=NEW.check_kind)
BEGIN
 UPDATE hive_changes SET state='rejected',updated=datetime('now','subsec')
 WHERE project=OLD.project AND basis=OLD.check_kind AND state='pending'
 AND (SELECT count(DISTINCT issue) FROM hive_runs WHERE project=OLD.project AND check_kind=OLD.check_kind AND verdict='fail')<2;
END;
