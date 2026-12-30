-- Explicit primary repo per project. No backfill: with no flag set, the
-- first-linked repo (rowid) is primary.
ALTER TABLE project_repos ADD COLUMN is_primary INTEGER NOT NULL DEFAULT 0;
