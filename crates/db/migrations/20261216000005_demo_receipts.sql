-- The journal outlives cards so deleting an issue cannot orphan a pending close.
CREATE TABLE demo_runs (
  id BLOB PRIMARY KEY NOT NULL,
  issue BLOB NOT NULL, project BLOB NOT NULL, target BLOB NOT NULL,
  turn BLOB NOT NULL UNIQUE, account TEXT NOT NULL, revision TEXT NOT NULL,
  started INTEGER NOT NULL DEFAULT(unixepoch()),
  phase TEXT NOT NULL DEFAULT 'preflight' CHECK(phase IN
    ('preflight','opening','owned','patching','settled','closing','verified','failed','uncertain')),
  revoked INTEGER NOT NULL DEFAULT 0,
  close_sent INTEGER NOT NULL DEFAULT 0, position TEXT, open_ack TEXT, patch_ack TEXT, close_ack TEXT,
  failure TEXT, lease INTEGER NOT NULL DEFAULT(unixepoch()+360),
  retries INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX demo_account_lock ON demo_runs(account) WHERE phase NOT IN ('verified','failed');
CREATE UNIQUE INDEX demo_effect_once ON demo_runs(issue,target) WHERE phase<>'failed' OR open_ack IS NOT NULL;
CREATE TRIGGER demo_result AFTER UPDATE OF phase ON demo_runs
WHEN NEW.phase IN ('verified','failed','uncertain') AND OLD.phase<>NEW.phase
BEGIN
 INSERT INTO captain_reviews(issue,source,reason)
 SELECT NEW.issue,t.issue,CASE WHEN s.is_terminal THEN 'dependency' ELSE 'child' END
 FROM current_plan_targets t JOIN issues c ON c.id=t.issue JOIN project_statuses s ON s.id=c.status_id
 WHERE t.id=NEW.target AND t.parent=NEW.issue AND t.project=NEW.project
 ON CONFLICT(issue,reason,source) DO UPDATE SET notices=0,due=unixepoch(),receipt=randomblob(16);
END;
