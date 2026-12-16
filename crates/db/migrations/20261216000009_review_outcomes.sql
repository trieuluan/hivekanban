-- A receipt identifies one delivery. An outcome acknowledges only that delivery.
DROP VIEW captain_review_state;
ALTER TABLE captain_reviews ADD COLUMN outcome TEXT CHECK(outcome IN
 ('resolved','awaiting_owner','blocked','delegated','waiting'));
ALTER TABLE captain_reviews ADD COLUMN summary TEXT;
CREATE UNIQUE INDEX captain_review_receipt ON captain_reviews(receipt);

-- Existing completed handoffs already in a review column wait for a human.
-- Never infer success, schedule work, or move an issue during upgrade.
UPDATE captain_reviews SET outcome='awaiting_owner'
 WHERE reason='crew' AND notices>0 AND EXISTS (
 SELECT 1 FROM captain_review_ready r JOIN issues i ON i.id=r.issue
 JOIN project_statuses s ON s.id=i.status_id
 WHERE r.receipt=captain_reviews.receipt AND r.turn_status='completed'
 AND lower(trim(s.name)) IN ('in review','review','chờ duyệt','nghiệm thu')
 AND (SELECT e.status FROM execution_processes e WHERE e.session_id=r.source
      AND e.dropped=0 AND e.run_reason='codingagent' ORDER BY e.created_at DESC,e.rowid DESC LIMIT 1)='completed');

DROP TRIGGER captain_review_superseded;
CREATE TRIGGER captain_review_superseded AFTER UPDATE OF receipt ON captain_reviews
WHEN NEW.receipt<>OLD.receipt
BEGIN
 UPDATE captain_reviews SET review_execution=NULL,outcome=NULL,summary=NULL
 WHERE receipt=NEW.receipt;
END;

-- Moving a card retires a prior request for input, never an unreviewed delivery.
DROP TRIGGER captain_dependency_changed;
CREATE TRIGGER captain_dependency_changed AFTER UPDATE OF status_id ON issues
WHEN OLD.status_id<>NEW.status_id
BEGIN
    DELETE FROM captain_reviews WHERE (issue=NEW.id AND outcome IN ('awaiting_owner','blocked'))
      OR (issue=NEW.id AND EXISTS(
      SELECT 1 FROM project_statuses WHERE id=NEW.status_id AND is_terminal=1))
      OR (reason='dependency' AND source=NEW.id);
    INSERT INTO captain_reviews(issue,source,reason)
    SELECT i.id,NEW.id,'dependency' FROM issues i
    WHERE i.project_id=NEW.project_id AND i.id<>NEW.id
      AND (i.id=NEW.parent_issue_id OR EXISTS(
        SELECT 1 FROM issue_relationships rel WHERE rel.issue_id=NEW.id
          AND rel.related_issue_id=i.id AND rel.relationship_type='blocking'))
      AND EXISTS(SELECT 1 FROM project_statuses WHERE id=NEW.status_id AND is_terminal=1);
END;

CREATE VIEW captain_review_state AS
 SELECT a.*,
 CASE
   WHEN outcome IS NOT NULL THEN outcome
   WHEN turn_status='running' THEN 'reviewing'
   WHEN turn_status='killed' THEN 'stopped'
   WHEN turn_status='completed' AND reason='child' AND EXISTS(
     SELECT 1 FROM issues c WHERE c.id=a.source AND
     json_extract(CASE WHEN json_valid(c.extension_metadata) THEN c.extension_metadata END,'$.plan_workflow.status')='awaiting_approval') THEN 'awaiting_plan'
   WHEN notices>=2 AND turn_status='failed' THEN 'turn_failed'
   WHEN notices>=2 THEN 'unconfirmed'
   WHEN due<=unixepoch()-300 THEN 'overdue'
   WHEN notices=1 THEN 'recheck'
   ELSE 'queued'
 END AS progress
 FROM captain_review_ready a
 WHERE NOT EXISTS(SELECT 1 FROM execution_holds h WHERE h.issue IN (a.issue,a.source));
