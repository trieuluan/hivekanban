-- NULL preserves all existing single-turn grants.
ALTER TABLE remediation_findings ADD COLUMN local_remaining INTEGER CHECK(local_remaining BETWEEN 0 AND 3);
ALTER TABLE remediation_findings ADD COLUMN local_stage INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remediation_decisions ADD COLUMN local_scope INTEGER NOT NULL DEFAULT 0;
ALTER TABLE remediation_runs ADD COLUMN local_outcome TEXT;
