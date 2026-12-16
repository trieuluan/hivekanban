-- No historical workspace is implicitly enrolled in automatic removal.
CREATE TABLE crew_resource_policy (
    scope TEXT PRIMARY KEY NOT NULL,
    settings TEXT NOT NULL CHECK(json_valid(settings))
);
CREATE TABLE crew_resource_history (
    id INTEGER PRIMARY KEY,
    workspace BLOB NOT NULL,
    execution BLOB,
    resource TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    automatic INTEGER NOT NULL,
    created INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE TABLE crew_resource_runs (
    execution BLOB PRIMARY KEY NOT NULL REFERENCES execution_processes(id) ON DELETE CASCADE,
    before_paths TEXT NOT NULL,
    created_paths TEXT
);
-- Only execution-private scratch subdirectories can receive a retention lease.
CREATE TABLE crew_resource_leases (
    execution BLOB NOT NULL,
    workspace BLOB NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('logs','chrome')),
    identity TEXT NOT NULL,
    expires INTEGER NOT NULL,
    PRIMARY KEY(execution,kind)
);
