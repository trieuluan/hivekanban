-- One owner confirmation consumes exactly one immutable execution scope.
-- Historical plan approvals and child links do not create grants.
CREATE TABLE plan_runs (
 id BLOB PRIMARY KEY NOT NULL,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
 parent BLOB,
 crew BLOB NOT NULL,
 owner_turn BLOB,
 approved_plan TEXT,
 scope TEXT NOT NULL,
 revision TEXT NOT NULL,
 image TEXT NOT NULL,
 migration TEXT NOT NULL,
 digest TEXT NOT NULL,
 started INTEGER NOT NULL DEFAULT(unixepoch()),
 state TEXT NOT NULL CHECK(state IN ('running','verified','failed','interrupted')),
 UNIQUE(issue,scope)
);
CREATE UNIQUE INDEX plan_run_active ON plan_runs(coalesce(parent,issue)) WHERE state='running';
CREATE TRIGGER plan_run_result AFTER UPDATE OF state ON plan_runs
WHEN OLD.state='running' AND NEW.state<>'running' AND NEW.parent IS NOT NULL
BEGIN
 INSERT INTO captain_reviews(issue,source,reason)
 SELECT p.id,c.id,'child' FROM issues p JOIN issues c ON c.parent_issue_id=p.id
 WHERE p.id=NEW.parent AND c.id=NEW.issue AND p.project_id=NEW.project AND c.project_id=NEW.project
 ON CONFLICT(issue,reason,source) DO UPDATE SET notices=0,receipt=randomblob(16),due=unixepoch();
END;
