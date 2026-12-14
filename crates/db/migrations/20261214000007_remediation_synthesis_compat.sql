-- A previous client could deliver a notice without forwarding the resolution.
-- Requeue only unanswered notices once, preserving holds and spent grants.
UPDATE remediation_findings SET notice_count=0, notified_at=NULL
 WHERE paused=0 AND kind='EXTERNAL_LIMIT' AND decision LIKE 'resume:%'
   AND strategy IN ('preflight_blocked','investigation_blocked')
   AND resolution='' AND notice_count=1 AND notified_at IS NOT NULL
   AND local_remaining IS NULL AND retry_at IS NULL;
