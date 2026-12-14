-- Durable review hints only. No transition here grants or spends authority.
CREATE TABLE captain_reviews (
    issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    source BLOB NOT NULL,
    reason TEXT NOT NULL,
    receipt BLOB NOT NULL DEFAULT (randomblob(16)),
    notices INTEGER NOT NULL DEFAULT 0,
    due INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY(issue,reason,source)
);
CREATE INDEX captain_reviews_due ON captain_reviews(due) WHERE notices<2;

CREATE TRIGGER captain_crew_finished AFTER UPDATE OF status ON execution_processes
WHEN NEW.run_reason='codingagent' AND NEW.dropped=0 AND OLD.status='running'
  AND NEW.status IN ('completed','failed')
BEGIN
    INSERT INTO captain_reviews(issue,source,reason)
    SELECT iw.issue_id,s.id,'crew' FROM sessions s
      JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id
      WHERE s.id=NEW.session_id
    ON CONFLICT(issue,reason,source) DO UPDATE SET
      notices=0,receipt=randomblob(16),due=unixepoch();
END;

CREATE TRIGGER captain_dependency_changed AFTER UPDATE OF status_id ON issues
WHEN OLD.status_id<>NEW.status_id
BEGIN
    DELETE FROM captain_reviews WHERE (issue=NEW.id AND (notices>0 OR EXISTS(
      SELECT 1 FROM project_statuses WHERE id=NEW.status_id AND is_terminal=1)))
      OR (reason='dependency' AND source=NEW.id);
    INSERT INTO captain_reviews(issue,source,reason)
    SELECT i.id,NEW.id,'dependency' FROM issues i
    WHERE i.project_id=NEW.project_id AND i.id<>NEW.id
      AND (i.id=NEW.parent_issue_id OR EXISTS(
        SELECT 1 FROM issue_relationships rel WHERE rel.issue_id=NEW.id
          AND rel.related_issue_id=i.id AND rel.relationship_type='blocking'))
      AND EXISTS(SELECT 1 FROM project_statuses WHERE id=NEW.status_id AND is_terminal=1);
END;

CREATE TRIGGER captain_review_cleanup AFTER DELETE ON sessions
BEGIN
    DELETE FROM captain_reviews WHERE source=OLD.id AND reason='crew';
END;
CREATE TRIGGER captain_dependency_cleanup AFTER DELETE ON issues
BEGIN
    DELETE FROM captain_reviews WHERE source=OLD.id AND reason='dependency';
END;
