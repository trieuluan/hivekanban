-- Reviews are durable evidence notifications. None of these writes mutate a grant.
CREATE VIEW captain_unresolved_setup AS
 SELECT f.issue, f.grant_session AS source, f.version, f.code
 FROM remediation_findings f
 WHERE f.strategy='preflight_blocked' AND f.grant_once=1 AND f.kind!='PASS'
 AND f.grant_session IS NOT NULL AND f.paused=0
 AND json_extract(CASE WHEN json_valid(f.resolution) THEN f.resolution END,'$.cause') IN ('setup','isolation')
 AND json_extract(CASE WHEN json_valid(f.resolution) THEN f.resolution END,'$.dependency') IS NULL;

INSERT OR IGNORE INTO captain_reviews(issue,source,reason)
 SELECT issue,source,'obstacle' FROM captain_unresolved_setup;

CREATE TRIGGER captain_obstacle_recorded AFTER UPDATE OF resolution,strategy,version,paused ON remediation_findings
WHEN NEW.version<>OLD.version OR NEW.strategy<>OLD.strategy OR NEW.paused<>OLD.paused OR NEW.resolution<>OLD.resolution
BEGIN
 INSERT INTO captain_reviews(issue,source,reason)
 SELECT issue,source,'obstacle' FROM captain_unresolved_setup WHERE issue=NEW.issue AND code=NEW.code
 ON CONFLICT(issue,reason,source) DO UPDATE SET notices=0,receipt=randomblob(16),due=unixepoch();
END;

-- Plan review can happen long before a child enters a terminal board column.
CREATE TRIGGER captain_child_plan AFTER UPDATE OF extension_metadata ON issues
WHEN NEW.parent_issue_id IS NOT NULL AND
 json_extract(CASE WHEN json_valid(NEW.extension_metadata) THEN NEW.extension_metadata END,'$.plan_workflow.status')
 IS NOT json_extract(CASE WHEN json_valid(OLD.extension_metadata) THEN OLD.extension_metadata END,'$.plan_workflow.status')
BEGIN
 INSERT INTO captain_reviews(issue,source,reason)
 SELECT id,NEW.id,'child' FROM issues WHERE id=NEW.parent_issue_id AND project_id=NEW.project_id
 ON CONFLICT(issue,reason,source) DO UPDATE SET notices=0,receipt=randomblob(16),due=unixepoch();
END;

CREATE TRIGGER captain_parent_result AFTER UPDATE OF status ON execution_processes
WHEN NEW.run_reason='codingagent' AND OLD.status='running' AND NEW.dropped=0 AND NEW.status IN ('completed','failed')
BEGIN
 INSERT INTO captain_reviews(issue,source,reason)
 SELECT parent.id,c.id,'child' FROM sessions s JOIN issue_workspaces iw ON iw.workspace_id=s.workspace_id
 JOIN issues c ON c.id=iw.issue_id JOIN issues parent ON c.parent_issue_id=parent.id AND parent.project_id=c.project_id
 WHERE s.id=NEW.session_id
 ON CONFLICT(issue,reason,source) DO UPDATE SET notices=0,receipt=randomblob(16),due=unixepoch();
END;

CREATE TRIGGER captain_child_review_cleanup AFTER DELETE ON issues
BEGIN
 DELETE FROM captain_reviews WHERE reason IN ('child','unassigned') AND source=OLD.id;
END;

-- A missing initial assignment needs one reminder even if the process exited
-- between creating a child and starting its first workspace.
CREATE TRIGGER captain_child_pending AFTER INSERT ON issues
WHEN NEW.parent_issue_id IS NOT NULL AND json_extract(CASE WHEN json_valid(NEW.extension_metadata)
 THEN NEW.extension_metadata END,'$.agent_child')=1
BEGIN
 INSERT OR IGNORE INTO captain_reviews(issue,source,reason,due)
 SELECT id,NEW.id,'unassigned',unixepoch()+900 FROM issues
 WHERE id=NEW.parent_issue_id AND project_id=NEW.project_id;
END;
CREATE TRIGGER captain_assignment_received AFTER INSERT ON issue_workspaces
BEGIN
 DELETE FROM captain_reviews WHERE source=NEW.issue_id AND reason='unassigned';
END;

-- Retire the original unassigned setup notice when a child takes over.
-- Its result or terminal transition supplies the next independent event.
DELETE FROM captain_reviews WHERE reason='obstacle' AND EXISTS (
 SELECT 1 FROM issues c JOIN project_statuses st ON c.status_id=st.id
 WHERE c.parent_issue_id=captain_reviews.issue AND st.is_terminal=0);
CREATE TRIGGER captain_prerequisite_started AFTER INSERT ON issues
WHEN NEW.parent_issue_id IS NOT NULL
BEGIN
 DELETE FROM captain_reviews WHERE reason='obstacle' AND issue=NEW.parent_issue_id;
END;
