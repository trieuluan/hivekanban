-- Captain acceptance is a completion record, never an owner authorization.
CREATE TABLE captain_acceptances (
 receipt BLOB PRIMARY KEY NOT NULL,
 issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
 captain BLOB NOT NULL,
 turn BLOB NOT NULL,
 execution BLOB NOT NULL,
 summary TEXT NOT NULL,
 accepted_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER retire_crew_criteria AFTER UPDATE OF extension_metadata ON issues
WHEN json_extract(CASE WHEN json_valid(NEW.extension_metadata) THEN NEW.extension_metadata END,'$.read_only_criteria')
 IS NOT json_extract(CASE WHEN json_valid(OLD.extension_metadata) THEN OLD.extension_metadata END,'$.read_only_criteria')
BEGIN
 UPDATE crew_task_runs SET superseded=1 WHERE issue=NEW.id AND superseded=0;
END;
