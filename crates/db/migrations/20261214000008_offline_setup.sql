-- A reservation can have at most one offline attempt. Existing grants stay idle.
ALTER TABLE remediation_findings ADD COLUMN offline_setup TEXT NOT NULL DEFAULT '';
