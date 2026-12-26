-- A new grant invalidates previous trials. No existing project grants data access.
CREATE TABLE hive_auto (
 project BLOB PRIMARY KEY REFERENCES hive_learning(project) ON DELETE CASCADE,
 grant_id BLOB NOT NULL UNIQUE, route TEXT NOT NULL, model TEXT NOT NULL,
 port INTEGER NOT NULL, next_at INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER hive_auto_stop AFTER UPDATE OF enabled ON hive_learning WHEN NEW.enabled=0 BEGIN
 DELETE FROM hive_auto WHERE project=NEW.project;
END;
CREATE TABLE hive_auto_trials (
 id BLOB PRIMARY KEY, project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 grant_id BLOB NOT NULL, change_id BLOB NOT NULL REFERENCES hive_changes(id) ON DELETE CASCADE,
 issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
 reference TEXT NOT NULL, started INTEGER NOT NULL DEFAULT(unixepoch()),
 outcome TEXT NOT NULL DEFAULT 'running', model TEXT, replay BLOB REFERENCES hive_replays(id) ON DELETE SET NULL,
 UNIQUE(grant_id,change_id,issue), UNIQUE(grant_id,change_id,reference)
);
CREATE INDEX hive_auto_budget ON hive_auto_trials(project,started);
CREATE TABLE hive_auto_decisions (
 change_id BLOB PRIMARY KEY REFERENCES hive_changes(id) ON DELETE CASCADE,
 activation INTEGER, reason TEXT NOT NULL, wins INTEGER NOT NULL, samples INTEGER NOT NULL
);
-- Only count runs that actually received a particular automatically activated version.
CREATE TABLE hive_auto_exposure (
 execution BLOB REFERENCES execution_processes(id) ON DELETE CASCADE,
 change_id BLOB REFERENCES hive_changes(id) ON DELETE CASCADE,
 activation INTEGER NOT NULL, PRIMARY KEY(execution,change_id)
);
CREATE INDEX hive_auto_exposed ON hive_auto_exposure(change_id,activation);
CREATE TABLE hive_auto_scans (
 change_id BLOB PRIMARY KEY REFERENCES hive_changes(id) ON DELETE CASCADE,
 checked_at INTEGER NOT NULL
);
CREATE TRIGGER hive_auto_watch AFTER UPDATE OF verdict,check_kind ON hive_runs
WHEN NEW.verdict='fail' AND EXISTS(SELECT 1 FROM hive_auto WHERE project=NEW.project)
BEGIN
 UPDATE hive_auto_decisions SET reason='Auto rollback after two verified failures'
 WHERE change_id IN (SELECT id FROM hive_changes WHERE state='active' AND project=NEW.project AND basis=NEW.check_kind
 AND id IN (SELECT e.change_id FROM hive_auto_exposure e JOIN hive_auto_decisions d
   ON d.change_id=e.change_id AND e.activation=d.activation WHERE e.execution=NEW.execution
   AND d.activation=(SELECT MAX(seq) FROM hive_history WHERE change_id=e.change_id))
 AND 2=(SELECT count(DISTINCT issue) FROM (
    SELECT h.issue,h.verdict FROM hive_runs h JOIN hive_auto_exposure x ON x.execution=h.execution
    JOIN hive_auto_decisions d ON d.change_id=x.change_id AND x.activation=d.activation
    WHERE x.change_id=hive_changes.id AND h.check_kind=NEW.check_kind AND h.project=NEW.project
    AND h.verdict IN ('pass','fail') ORDER BY h.recorded DESC,h.rowid DESC LIMIT 2
 ) WHERE verdict='fail'));
 UPDATE hive_changes SET state='reverted',updated=datetime('now','subsec')
 WHERE project=NEW.project AND state='active' AND id IN
 (SELECT change_id FROM hive_auto_decisions WHERE activation IS NOT NULL AND reason='Auto rollback after two verified failures');
END;
CREATE TRIGGER hive_auto_reverted AFTER UPDATE OF state ON hive_changes
WHEN NEW.state='reverted' AND OLD.state='active' AND EXISTS(SELECT 1 FROM hive_auto_decisions WHERE change_id=NEW.id)
BEGIN
 UPDATE hive_auto_decisions SET activation=NULL WHERE change_id=NEW.id;
END;
