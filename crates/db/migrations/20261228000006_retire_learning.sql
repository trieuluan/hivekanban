-- Retire all learning jobs and retain historical records without writers.
DROP TRIGGER IF EXISTS hive_auto_reverted;
DROP TRIGGER IF EXISTS hive_auto_stop;
DROP TRIGGER IF EXISTS hive_auto_watch;
DROP TRIGGER IF EXISTS hive_cancel_trials;
DROP TRIGGER IF EXISTS hive_captain_complete;
DROP TRIGGER IF EXISTS hive_captain_unshare;
DROP TRIGGER IF EXISTS hive_capture;
DROP TRIGGER IF EXISTS hive_close_trial;
DROP TRIGGER IF EXISTS hive_disqualify;
DROP TRIGGER IF EXISTS hive_drop;
DROP TRIGGER IF EXISTS hive_finish_trial;
DROP TRIGGER IF EXISTS hive_history_record;
DROP TRIGGER IF EXISTS hive_inherited_stop;
DROP TRIGGER IF EXISTS hive_inherited_unshare;
DROP TRIGGER IF EXISTS hive_invalidate_replay;
DROP TRIGGER IF EXISTS hive_queue;
DROP TRIGGER IF EXISTS hive_retire_suggestion;
DROP TRIGGER IF EXISTS hive_review_cancel;
DROP TRIGGER IF EXISTS hive_review_changed;
DROP TRIGGER IF EXISTS hive_revoke_delete;
DROP TRIGGER IF EXISTS hive_revoke_edit;
DROP TRIGGER IF EXISTS hive_schedule_trial;
DROP TRIGGER IF EXISTS hive_scope_identity;
DROP TRIGGER IF EXISTS hive_unshare;
DROP TRIGGER IF EXISTS hive_unshare_inflight;
DROP VIEW IF EXISTS hive_captain_target;
DROP VIEW IF EXISTS hive_feedback_target;
DROP VIEW IF EXISTS hive_pending_feedback;
DROP VIEW IF EXISTS hive_replay_sources;
DROP VIEW IF EXISTS hive_verified;

CREATE TABLE router_clients(project BLOB PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE);
INSERT INTO router_clients SELECT project FROM hive_learning WHERE enabled=1 AND sharing=1;
INSERT INTO hive_overrides(project,observe) SELECT project,0 FROM hive_learning WHERE enabled=0
ON CONFLICT(project) DO UPDATE SET observe=0;
ALTER TABLE hive_policy RENAME TO verification_policy;
ALTER TABLE hive_overrides RENAME TO verification_overrides;
ALTER TABLE hive_policy_history RENAME TO verification_policy_history;
ALTER TABLE hive_observations RENAME TO verification_observations;
ALTER TABLE hive_trust RENAME TO verification_trust;

-- Only a completed Captain turn advances the project checkpoint.
ALTER TABLE captain_loop_intent ADD COLUMN checkpoint TEXT;
ALTER TABLE captain_loop_intent ADD COLUMN dispatched BLOB;
ALTER TABLE captain_loop_intent ADD COLUMN candidate TEXT;
ALTER TABLE captain_loop_intent ADD COLUMN notices TEXT;
