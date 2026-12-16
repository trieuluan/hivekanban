-- One optional, explicitly applied pipeline preset per project. No execution grants.
CREATE TABLE project_playbooks (
    project BLOB PRIMARY KEY NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    pipeline TEXT NOT NULL,
    stages TEXT NOT NULL CHECK(json_valid(stages) AND json_type(stages)='array'),
    revision BLOB NOT NULL
);
