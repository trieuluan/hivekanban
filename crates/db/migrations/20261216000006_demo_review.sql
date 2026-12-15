-- Snapshot the one setup finding at reservation. A receipt grants no authority.
CREATE VIEW demo_review_candidates AS
SELECT r.id, f.code, f.version, f.grant_session AS crew, f.decision, f.goal, f.resolution
FROM demo_runs r JOIN remediation_findings f ON f.issue=r.issue AND f.baseline=r.revision
JOIN current_plan_targets t ON t.id=r.target AND t.project=r.project AND t.parent=r.issue
JOIN sessions s ON s.id=f.grant_session
JOIN issue_workspaces iw ON iw.issue_id=f.issue AND iw.workspace_id=s.workspace_id
WHERE r.revoked=0 AND t.state='verified' AND t.revision=r.revision
AND f.kind='EXTERNAL_LIMIT' AND f.strategy IN ('preflight','preflight_blocked')
AND f.grant_once=1 AND f.grant_session=f.report_session AND f.paused=0
AND f.captain_pending=0 AND f.local_remaining IS NULL AND f.retry_at IS NULL
AND f.inspection_plan IS NULL AND f.offline_setup='' AND f.restore_plan=''
AND f.decision LIKE 'resume:%' AND json_extract(NULLIF(f.resolution,''),'$.cause')='setup'
AND (SELECT count(*) FROM remediation_findings a WHERE a.issue=f.issue AND a.kind!='PASS')=1
AND NOT EXISTS(SELECT 1 FROM remediation_activity a WHERE a.issue=f.issue)
AND (SELECT unixepoch(d.created_at) FROM remediation_decisions d
     WHERE d.issue=f.issue AND d.code=f.code AND d.decision=f.decision ORDER BY d.rowid DESC LIMIT 1)<=r.started;

CREATE TABLE demo_reviews AS SELECT * FROM demo_review_candidates
WHERE id IN (SELECT id FROM demo_runs WHERE phase='verified');
CREATE UNIQUE INDEX demo_review_once ON demo_reviews(id);
CREATE TRIGGER demo_review_pin AFTER INSERT ON demo_runs BEGIN
 INSERT INTO demo_reviews SELECT * FROM demo_review_candidates WHERE id=NEW.id;
END;

-- An already verified receipt survives loss of the Captain response.
CREATE VIEW verified_demo_receipts AS
SELECT r.id,r.issue,r.project,t.issue AS child,r.revision
FROM demo_runs r JOIN current_plan_targets t ON t.id=r.target AND t.parent=r.issue
 AND t.project=r.project AND t.state='verified' AND t.revision=r.revision
WHERE r.phase='verified' AND r.revoked=0 AND r.position IS NOT NULL AND r.close_sent=1
 AND r.open_ack IS NOT NULL AND r.patch_ack IS NOT NULL AND r.close_ack IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM isolated_cleanup x WHERE x.id=r.id)
 AND NOT EXISTS(SELECT 1 FROM demo_runs newer WHERE newer.issue=r.issue AND newer.rowid>r.rowid);

DROP VIEW captain_review_state;
CREATE VIEW captain_review_state AS
 SELECT a.*, d.id AS demo_receipt,
 CASE
   WHEN turn_status='running' THEN 'reviewing'
   WHEN turn_status='killed' THEN 'stopped'
   WHEN turn_status='completed' AND evidence='verified' AND goal='schema' AND d.id IS NULL
     AND EXISTS(SELECT 1 FROM remediation_findings f WHERE f.issue=a.issue AND f.strategy='preflight_blocked' AND f.kind!='PASS')
     THEN 'schema_only'
   WHEN turn_status='completed' AND reason='child' AND EXISTS(
     SELECT 1 FROM issues c WHERE c.id=a.source AND
     json_extract(c.extension_metadata,'$.plan_workflow.status')='awaiting_approval') THEN 'awaiting_plan'
   WHEN notices>=2 AND turn_status='failed' THEN 'turn_failed'
   WHEN notices>=2 THEN 'stalled'
   WHEN due<=unixepoch()-300 THEN 'overdue'
   WHEN notices=1 THEN 'recheck'
   ELSE 'queued'
 END AS progress
 FROM captain_review_ready a LEFT JOIN verified_demo_receipts d ON d.issue=a.issue AND d.child=a.source
 WHERE NOT EXISTS(SELECT 1 FROM demo_runs dr WHERE dr.issue=a.issue AND dr.phase NOT IN ('failed','verified','uncertain'));

-- An accepted PATCH alone does not imply the Crew observed and settled it.
CREATE TABLE demo_settlements (run BLOB PRIMARY KEY NOT NULL REFERENCES demo_runs(id) ON DELETE CASCADE);
CREATE TRIGGER demo_settled AFTER UPDATE OF phase ON demo_runs
WHEN OLD.phase='patching' AND NEW.phase='settled' AND NEW.revoked=0
 AND NEW.open_ack IS NOT NULL AND NEW.patch_ack IS NOT NULL AND NEW.position IS NOT NULL
BEGIN
 INSERT INTO demo_settlements(run) VALUES(NEW.id);
END;
