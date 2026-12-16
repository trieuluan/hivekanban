-- One immutable assignment snapshot per Crew execution. Reports are evidence only.
CREATE TABLE crew_task_runs (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    execution BLOB NOT NULL UNIQUE REFERENCES execution_processes(id) ON DELETE CASCADE,
    issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    workspace BLOB NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    revision BLOB NOT NULL,
    superseded INTEGER NOT NULL DEFAULT 0,
    contract TEXT NOT NULL
);
CREATE INDEX crew_task_history ON crew_task_runs(workspace,issue,seq DESC);
CREATE TABLE crew_task_items (
    execution BLOB NOT NULL REFERENCES crew_task_runs(execution) ON DELETE CASCADE,
    criterion TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN ('pending','working','verified','waiting','blocked','owner','uncertain')),
    detail TEXT NOT NULL,
    PRIMARY KEY(execution,criterion)
);

-- Editing scope retires old claims immediately, even if the title is later restored.
CREATE TRIGGER retire_crew_task_revision AFTER UPDATE OF title,description ON issues
WHEN NEW.title IS NOT OLD.title OR NEW.description IS NOT OLD.description
BEGIN
    UPDATE crew_task_runs SET superseded=1 WHERE issue=NEW.id AND superseded=0;
END;
CREATE INDEX crew_task_issue ON crew_task_runs(issue) WHERE superseded=0;
