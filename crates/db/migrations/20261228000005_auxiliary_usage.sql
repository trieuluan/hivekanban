-- Keep helper calls billable without attributing the execution to their model.
ALTER TABLE usage_events ADD COLUMN auxiliary INTEGER NOT NULL DEFAULT 0;
