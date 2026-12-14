-- The composer issues a short-lived receipt. Only the original running turn
-- can redeem it. Retain a digest and provenance, never a second prompt copy.
CREATE TABLE captain_owner_turns (
 id BLOB PRIMARY KEY NOT NULL,
 session BLOB NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 marker TEXT NOT NULL UNIQUE,
 digest BLOB NOT NULL,
 cards TEXT NOT NULL,
 expires INTEGER NOT NULL,
 execution BLOB UNIQUE REFERENCES execution_processes(id) ON DELETE CASCADE,
 claimed INTEGER NOT NULL DEFAULT 0,
 issue BLOB,
 effect TEXT
);
CREATE INDEX owner_turn_session ON captain_owner_turns(session,expires);
CREATE TRIGGER bind_owner_turn AFTER INSERT ON execution_processes
WHEN NEW.run_reason='codingagent' AND NEW.dropped=0 AND json_valid(NEW.executor_action)
BEGIN
 UPDATE captain_owner_turns SET execution=NEW.id
 WHERE session=NEW.session_id AND execution IS NULL AND expires>unixepoch()
 AND substr(json_extract(NEW.executor_action,'$.typ.prompt'),-length(marker))=marker;
END;
