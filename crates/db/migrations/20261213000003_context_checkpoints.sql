CREATE TABLE context_policy (
 session_id BLOB PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
 automatic INTEGER NOT NULL DEFAULT 1,
 deferred TEXT,
 restore_id BLOB
);
CREATE TABLE context_checkpoints (
 id BLOB PRIMARY KEY,
 source BLOB NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 target BLOB REFERENCES sessions(id) ON DELETE SET NULL,
 executor TEXT NOT NULL,
 kind TEXT NOT NULL,
 summary TEXT NOT NULL,
 engine TEXT NOT NULL,
 native_execution BLOB UNIQUE,
 consumed_by BLOB REFERENCES execution_processes(id) ON DELETE SET NULL,
 created_at TEXT NOT NULL DEFAULT (datetime('now','subsec'))
);
CREATE INDEX context_source ON context_checkpoints(source,created_at);
CREATE INDEX context_target ON context_checkpoints(target,created_at);
