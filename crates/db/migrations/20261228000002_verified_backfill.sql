-- Backfill only exact, recent, unsent verdicts. Never match by timestamp or
-- by issue alone, reset retry state, or create receipts retroactively.
INSERT OR IGNORE INTO hive_outbox(execution,request,revision)
 SELECT h.execution,t.request,h.revision FROM hive_runs h
 JOIN hive_feedback_target t USING(execution) JOIN hive_receipts r ON r.request=t.request
 JOIN hive_learning l ON l.project=h.project JOIN execution_processes e ON e.id=h.execution
 WHERE h.verdict IN ('pass','fail') AND h.evidence IN ('owner','test')
 AND h.revision>COALESCE(h.feedback_revision,0) AND e.dropped=0
 AND l.enabled=1 AND l.sharing=1 AND r.created>unixepoch()-604800;
INSERT OR IGNORE INTO hive_captain_feedback(execution,project,request)
 SELECT t.execution,t.project,t.request FROM hive_captain_target t
 JOIN hive_receipts r ON r.request=t.request WHERE t.accepted AND r.created>unixepoch()-604800;
