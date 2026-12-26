-- One verdict per execution, regardless of the number of tool turns.
-- A combo/direct reply without an Auto receipt cannot be attributed.
ALTER TABLE hive_receipts ADD COLUMN attributable INTEGER NOT NULL DEFAULT 1;
CREATE VIEW hive_feedback_target AS
SELECT execution, request, model, port
FROM hive_receipts
WHERE rowid IN (
 SELECT MIN(rowid) FROM hive_receipts GROUP BY execution
 HAVING MIN(attributable)=1 AND MIN(model)=MAX(model) AND MIN(port)=MAX(port)
);
DROP TRIGGER hive_queue;
CREATE TRIGGER hive_queue AFTER UPDATE OF verdict,check_kind ON hive_runs
WHEN EXISTS(SELECT 1 FROM hive_learning WHERE project=NEW.project AND sharing=1 AND enabled=1)
BEGIN
 DELETE FROM hive_outbox WHERE execution=NEW.execution;
 INSERT INTO hive_outbox(execution,request,revision)
 SELECT execution,request,NEW.revision FROM hive_feedback_target WHERE execution=NEW.execution;
END;
-- Never let a later response turn a mixed execution into a training example.
CREATE TRIGGER hive_disqualify AFTER INSERT ON hive_receipts
WHEN EXISTS (SELECT 1 FROM hive_outbox WHERE execution=NEW.execution)
BEGIN
 DELETE FROM hive_outbox WHERE execution=NEW.execution
 AND NOT EXISTS (SELECT 1 FROM hive_feedback_target WHERE execution=NEW.execution);
END;

-- A running execution may not have a hive_runs row yet.
CREATE TRIGGER hive_unshare_inflight AFTER UPDATE OF sharing,enabled ON hive_learning
WHEN NEW.sharing=0 OR NEW.enabled=0
BEGIN
 DELETE FROM hive_receipts WHERE execution IN (
  SELECT e.id FROM execution_processes e JOIN sessions s ON s.id=e.session_id
  JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id
  JOIN issues i ON i.id=iw.issue_id WHERE i.project_id=NEW.project
 );
END;
