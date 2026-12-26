CREATE TABLE hive_benchmarks (
  id BLOB PRIMARY KEY NOT NULL,
  change_id BLOB NOT NULL REFERENCES hive_changes(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  suite TEXT NOT NULL,
  results TEXT NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now','subsec'))
);
CREATE INDEX hive_benchmarks_by_change ON hive_benchmarks(change_id, created DESC);
