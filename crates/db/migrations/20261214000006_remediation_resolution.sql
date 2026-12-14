-- One final synthesis for existing exhausted checks. Preserve decisions and run versions.
ALTER TABLE remediation_findings ADD COLUMN resolution TEXT NOT NULL DEFAULT '';
ALTER TABLE remediation_findings ADD COLUMN restore_plan TEXT NOT NULL DEFAULT '';
UPDATE remediation_findings SET notice_count=0, notified_at=NULL
 WHERE paused=0 AND kind='EXTERNAL_LIMIT' AND decision LIKE 'resume:%'
 AND strategy IN ('preflight_blocked','investigation_blocked');
