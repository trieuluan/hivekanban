-- One bounded row per issue. Every substantive write breaks the previous
-- attribution, including writes outside the issue API and same-ms edits.
CREATE TABLE captain_card_versions (
    issue BLOB PRIMARY KEY NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    revision BLOB NOT NULL DEFAULT (randomblob(16)),
    turn BLOB,
    base BLOB
);
INSERT INTO captain_card_versions(issue) SELECT id FROM issues;
CREATE TRIGGER captain_card_insert AFTER INSERT ON issues BEGIN
    INSERT INTO captain_card_versions(issue) VALUES(NEW.id);
END;
CREATE TRIGGER captain_card_update AFTER UPDATE ON issues
WHEN (OLD.project_id, OLD.status_id, OLD.title, OLD.description, OLD.priority,
      OLD.start_date, OLD.target_date, OLD.completed_at, OLD.parent_issue_id,
      OLD.extension_metadata, OLD.approval_owner, OLD.approval_at,
      OLD.approval_revision, OLD.approval_scope)
  IS NOT
     (NEW.project_id, NEW.status_id, NEW.title, NEW.description, NEW.priority,
      NEW.start_date, NEW.target_date, NEW.completed_at, NEW.parent_issue_id,
      NEW.extension_metadata, NEW.approval_owner, NEW.approval_at,
      NEW.approval_revision, NEW.approval_scope)
BEGIN
    UPDATE captain_card_versions SET revision=randomblob(16), turn=NULL, base=NULL WHERE issue=NEW.id;
END;

-- Comments are independent input, even if the next edit comes from Captain.
CREATE TRIGGER captain_comment_insert AFTER INSERT ON issue_comments BEGIN
    UPDATE captain_card_versions SET revision=randomblob(16), turn=NULL, base=NULL WHERE issue=NEW.issue_id;
END;
CREATE TRIGGER captain_comment_update AFTER UPDATE OF message ON issue_comments WHEN NEW.message IS NOT OLD.message BEGIN
    UPDATE captain_card_versions SET revision=randomblob(16), turn=NULL, base=NULL WHERE issue=NEW.issue_id;
END;
CREATE TRIGGER captain_comment_delete AFTER DELETE ON issue_comments BEGIN
    UPDATE captain_card_versions SET revision=randomblob(16), turn=NULL, base=NULL WHERE issue=OLD.issue_id;
END;
