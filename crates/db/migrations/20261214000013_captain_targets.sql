-- An inspection proposal is inert until the owner approves this exact version.
ALTER TABLE remediation_findings ADD COLUMN inspection_plan TEXT;
-- Preserve prior evidence and the existing Captain review, without restoring a grant.
UPDATE remediation_findings SET strategy='', version=version+1,notice_count=0,notified_at=NULL
WHERE strategy='external_review' AND captain_pending=1 AND grant_once=0;
