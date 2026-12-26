ALTER TABLE hive_learning ADD COLUMN benchmark_route TEXT;
CREATE TABLE hive_benchmark_jobs (
 change_id BLOB PRIMARY KEY NOT NULL REFERENCES hive_changes(id) ON DELETE CASCADE,
 route TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','failed'))
);
CREATE TRIGGER hive_schedule_trial AFTER INSERT ON hive_changes
WHEN NEW.state='pending' AND NEW.kind IN ('prompt','skill','overlay')
BEGIN
 INSERT INTO hive_benchmark_jobs(change_id,route)
 SELECT NEW.id, benchmark_route FROM hive_learning
 WHERE project=NEW.project AND enabled=1 AND benchmark_route IS NOT NULL;
END;
CREATE TRIGGER hive_cancel_trials AFTER UPDATE OF enabled,benchmark_route ON hive_learning
WHEN NEW.enabled=0 OR OLD.benchmark_route IS NOT NEW.benchmark_route
BEGIN
 DELETE FROM hive_benchmark_jobs WHERE change_id IN (SELECT id FROM hive_changes WHERE project=NEW.project);
 UPDATE hive_learning SET benchmark_route=NULL WHERE project=NEW.project AND enabled=0 AND benchmark_route IS NOT NULL;
END;
CREATE TRIGGER hive_close_trial AFTER UPDATE OF state,content ON hive_changes
BEGIN
 DELETE FROM hive_benchmark_jobs WHERE change_id=NEW.id;
 DELETE FROM hive_benchmarks WHERE change_id=NEW.id AND OLD.content<>NEW.content;
END;
CREATE TRIGGER hive_finish_trial AFTER INSERT ON hive_benchmarks
BEGIN
 DELETE FROM hive_benchmark_jobs WHERE change_id=NEW.change_id;
END;
