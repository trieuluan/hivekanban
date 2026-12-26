-- New attempts reserve their budget when inference begins.
ALTER TABLE hive_auto_trials ADD COLUMN budgeted INTEGER NOT NULL DEFAULT 1;
ALTER TABLE hive_auto_trials ADD COLUMN diagnostic TEXT NOT NULL DEFAULT '';
ALTER TABLE hive_auto_trials ADD COLUMN test_path TEXT;
ALTER TABLE hive_auto_trials ADD COLUMN stage TEXT NOT NULL DEFAULT 'selection';
CREATE INDEX hive_auto_inference ON hive_auto_trials(project,budgeted,started);
-- Existing grants did not cover automatically discovered source dependencies.
DELETE FROM hive_auto WHERE route='codex';
