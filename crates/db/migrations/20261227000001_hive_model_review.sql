-- Old grants did not authorize an additional inference.
ALTER TABLE hive_auto ADD COLUMN model_review INTEGER NOT NULL DEFAULT 0 CHECK(model_review IN (0,1));
CREATE TABLE hive_model_reviews (
 parent BLOB PRIMARY KEY NOT NULL REFERENCES hive_changes(id) ON DELETE CASCADE,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 grant_id BLOB NOT NULL,
 started INTEGER NOT NULL DEFAULT(unixepoch()),
 status TEXT NOT NULL CHECK(status IN ('running','ready','failed','cancelled','used')),
 model TEXT NOT NULL, rationale TEXT, plan TEXT, metrics TEXT
);
CREATE INDEX hive_review_budget ON hive_model_reviews(project,started);
CREATE TRIGGER hive_review_cancel AFTER DELETE ON hive_auto BEGIN
 UPDATE hive_model_reviews SET status='cancelled' WHERE grant_id=OLD.grant_id AND status IN ('running','ready');
END;
