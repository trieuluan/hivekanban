CREATE TABLE crew_browser_checks (
    execution_id BLOB NOT NULL REFERENCES execution_processes(id) ON DELETE CASCADE,
    run_id BLOB PRIMARY KEY,
    verdict TEXT NOT NULL,
    console_errors INTEGER NOT NULL DEFAULT 0,
    network_errors INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX crew_browser_execution ON crew_browser_checks(execution_id);
