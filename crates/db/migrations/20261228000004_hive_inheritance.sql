-- Permission to run a script does not imply permission to send code or results.
CREATE TABLE hive_scope (
 repo BLOB PRIMARY KEY REFERENCES hive_trust(repo) ON DELETE CASCADE,
 sharing INTEGER NOT NULL, model TEXT, port INTEGER NOT NULL
);
CREATE TABLE hive_inherited (
 project BLOB PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 grant_id BLOB, shared INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0
);
CREATE TRIGGER hive_inherited_stop AFTER DELETE ON hive_auto BEGIN
 INSERT INTO hive_inherited(project,revoked,shared)
 SELECT OLD.project,1,0 WHERE EXISTS(SELECT 1 FROM projects WHERE id=OLD.project)
 ON CONFLICT(project) DO UPDATE SET revoked=1;
 DELETE FROM hive_scheduler WHERE project=OLD.project;
END;
CREATE TRIGGER hive_inherited_unshare AFTER UPDATE OF sharing ON hive_learning
WHEN NEW.sharing=0 BEGIN
 UPDATE hive_inherited SET shared=0 WHERE project=NEW.project;
END;

-- Reconfirming a local repository must not revive the old remote's permissions.
CREATE TRIGGER hive_scope_identity BEFORE UPDATE OF identity ON hive_trust
WHEN OLD.identity <> NEW.identity BEGIN
 DELETE FROM hive_scope WHERE repo=OLD.repo;
END;
