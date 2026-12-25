-- Old and manual checkpoints retain ordinary phase routing.
ALTER TABLE context_checkpoints ADD COLUMN handoff_reason TEXT;
