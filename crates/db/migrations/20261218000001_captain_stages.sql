-- Keep the manual Git policy even after unlinking a card or restarting the app.
CREATE TABLE captain_stages (
    workspace_id BLOB PRIMARY KEY NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    issue_id BLOB NOT NULL,
    stage TEXT NOT NULL CHECK(stage IN ('design','implementation','qa')),
    source_execution_id BLOB UNIQUE,
    UNIQUE(issue_id, stage)
);
