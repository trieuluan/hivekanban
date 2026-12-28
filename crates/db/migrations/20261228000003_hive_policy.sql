-- Keep the original gate and sharing records intact. Missing permissions are not grants.
CREATE TABLE hive_policy (
 id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, observe INTEGER NOT NULL
);
INSERT INTO hive_policy VALUES(1,1,1);
CREATE TABLE hive_trust (
 repo BLOB PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
 identity TEXT NOT NULL, granted INTEGER NOT NULL, changed INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE hive_overrides (
 project BLOB PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 observe INTEGER CHECK(observe IN (0,1)), revision INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE hive_policy_history (
 seq INTEGER PRIMARY KEY, project BLOB, version INTEGER NOT NULL, snapshot TEXT NOT NULL,
 recorded INTEGER NOT NULL DEFAULT(unixepoch())
);
INSERT INTO hive_policy_history(project,version,snapshot)
 SELECT p.id,0,json_object('learning',l.enabled,'sharing',l.sharing,'verification',v.config,
 'route',a.route,'model',a.model,'grant',hex(a.grant_id))
 FROM projects p LEFT JOIN hive_learning l ON l.project=p.id
 LEFT JOIN verification_settings v ON v.project_id=p.id LEFT JOIN hive_auto a ON a.project=p.id;
CREATE TABLE hive_observations (
 execution BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 version INTEGER NOT NULL, report TEXT NOT NULL, recorded INTEGER NOT NULL DEFAULT(unixepoch())
);
CREATE TABLE hive_scheduler (
 project BLOB PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
 reason TEXT NOT NULL, checked INTEGER NOT NULL DEFAULT(unixepoch())
);
