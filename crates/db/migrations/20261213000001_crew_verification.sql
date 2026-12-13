CREATE TABLE verification_settings (
    project_id BLOB PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
    config TEXT NOT NULL
);
CREATE TABLE verification_reports (
    execution_id BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
    workspace_id BLOB NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    config TEXT NOT NULL,
    report TEXT NOT NULL
);
CREATE INDEX verification_workspace ON verification_reports(workspace_id);
