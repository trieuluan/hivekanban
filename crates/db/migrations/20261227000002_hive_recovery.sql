-- Retrying a transport interruption keeps the original reservation and trial identity.
ALTER TABLE hive_auto_trials ADD COLUMN recoveries INTEGER NOT NULL DEFAULT 0 CHECK(recoveries BETWEEN 0 AND 2);
ALTER TABLE hive_auto_trials ADD COLUMN requests INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hive_auto_trials ADD COLUMN calls_a INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hive_auto_trials ADD COLUMN calls_b INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hive_auto_trials ADD COLUMN touched INTEGER;
ALTER TABLE hive_auto_trials ADD COLUMN snapshot_key TEXT;
ALTER TABLE hive_auto_trials ADD COLUMN checkpoint TEXT;
ALTER TABLE hive_auto_trials ADD COLUMN pinned_model TEXT;
-- Older versions only retained a cumulative counter. Charge that upper bound
-- to BOTH arms when enforcing their caps. Only canonical stage strings qualify.
UPDATE hive_auto_trials SET requests=CAST(substr(stage,17) AS INTEGER)
WHERE budgeted=1 AND stage GLOB 'Arm [AB] · request [1-9]*'
 AND CAST(CAST(substr(stage,17) AS INTEGER) AS TEXT)=substr(stage,17)
 AND CAST(substr(stage,17) AS INTEGER) BETWEEN 1 AND 80;
UPDATE hive_auto_trials SET calls_a=min(40,requests),calls_b=min(40,requests)
WHERE requests>0 AND outcome IN ('running','interrupted','skipped');
UPDATE hive_auto_trials SET outcome='interrupted'
WHERE outcome='skipped' AND replay IS NULL AND requests BETWEEN 1 AND 39
 AND diagnostic LIKE '%Codex session interrupted. Check the CLI image, scope and Responses support.'
 AND EXISTS(SELECT 1 FROM hive_auto a WHERE a.grant_id=hive_auto_trials.grant_id AND a.route='codex');
CREATE INDEX hive_auto_recover ON hive_auto_trials(grant_id,change_id,outcome);
