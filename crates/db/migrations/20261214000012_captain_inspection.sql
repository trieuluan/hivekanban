-- No legacy grant opts in. Each observation is tied to an exact decision.
CREATE TABLE captain_inspection_rules (
 rule_id BLOB NOT NULL UNIQUE DEFAULT (randomblob(16)),
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 code TEXT NOT NULL,
 decision TEXT NOT NULL,
 scope TEXT NOT NULL CHECK(scope IN ('project','issue','session')),
 target BLOB NOT NULL,
 recipe TEXT NOT NULL,
 after_row INTEGER NOT NULL,
 PRIMARY KEY(project,code,decision,scope,target)
);
CREATE TABLE captain_inspections (
 id BLOB PRIMARY KEY NOT NULL,
 issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
 code TEXT NOT NULL,
 version INTEGER NOT NULL,
 session BLOB NOT NULL,
 decision_id BLOB NOT NULL REFERENCES remediation_decisions(id) ON DELETE CASCADE,
 state TEXT NOT NULL CHECK(state IN ('running','observed','failed','imported','stale')),
 observed TEXT NOT NULL DEFAULT '{}',
 started INTEGER NOT NULL DEFAULT (unixepoch()),
 UNIQUE(issue,code,version)
);
CREATE INDEX captain_inspection_decision ON captain_inspections(decision_id);
CREATE VIEW captain_inspectable AS
SELECT f.issue,f.code,f.version,f.grant_session AS session,i.project_id AS project,f.decision,
 (SELECT d.id FROM remediation_decisions d WHERE d.issue=f.issue AND d.code=f.code AND d.decision=f.decision ORDER BY d.rowid DESC LIMIT 1) AS decision_id
FROM remediation_findings f JOIN sessions s ON s.id=f.grant_session
JOIN workspaces w ON w.id=s.workspace_id AND w.archived=0
JOIN issue_workspaces iw ON iw.workspace_id=w.id AND iw.issue_id=f.issue
JOIN issues i ON i.id=f.issue
JOIN project_statuses ps ON ps.id=i.status_id AND ps.is_terminal=0 AND ps.hidden=0
WHERE f.kind='EXTERNAL_LIMIT' AND f.grant_once=1 AND f.paused=0 AND f.captain_pending=0
 AND f.decision LIKE 'resume: %' AND f.strategy IN ('preflight','preflight_blocked')
 AND f.local_remaining IS NULL AND f.recovery=0 AND f.retry_at IS NULL
 AND f.offline_setup='' AND f.preparation=''
 AND NOT EXISTS(SELECT 1 FROM remediation_activity a WHERE a.issue=f.issue)
 AND NOT EXISTS(SELECT 1 FROM remediation_findings other WHERE other.issue=f.issue AND other.captain_pending=1)
 AND NOT EXISTS(SELECT 1 FROM issue_workspaces link JOIN sessions t ON t.workspace_id=link.workspace_id
   JOIN execution_processes e ON e.session_id=t.id WHERE link.issue_id=f.issue AND e.status='running' AND e.dropped=0);

-- Never apply a saved rule to approvals already present when it was saved.
CREATE VIEW captain_auto_inspection AS
SELECT v.*,(SELECT r.recipe FROM captain_inspection_rules r JOIN remediation_decisions d ON d.id=v.decision_id
 WHERE r.project=v.project AND r.code=v.code AND r.decision=v.decision AND d.rowid>r.after_row
 AND r.target=CASE r.scope WHEN 'session' THEN v.session WHEN 'issue' THEN v.issue ELSE v.project END
 ORDER BY CASE r.scope WHEN 'session' THEN 1 WHEN 'issue' THEN 2 ELSE 3 END LIMIT 1) AS recipe
FROM captain_inspectable v
JOIN remediation_findings f ON f.issue=v.issue AND f.code=v.code
WHERE f.strategy='preflight' AND f.stalls=0 AND f.checks=0
AND NOT EXISTS (SELECT 1 FROM captain_inspections j WHERE j.decision_id=v.decision_id);

-- A notification is not a Crew launch. Retain an exact reference for the
-- second, bounded correction, including across server restarts.
ALTER TABLE remediation_findings ADD COLUMN notice_execution BLOB;
CREATE INDEX captain_notice_execution ON remediation_findings(notice_execution);

CREATE TRIGGER captain_inspection_issue_closed AFTER UPDATE OF status_id ON issues
WHEN EXISTS(SELECT 1 FROM project_statuses ps WHERE ps.id=NEW.status_id AND ps.is_terminal=1)
BEGIN
 DELETE FROM captain_inspection_rules WHERE scope='issue' AND target=NEW.id;
END;
CREATE TRIGGER captain_inspection_session_removed AFTER DELETE ON sessions BEGIN
 DELETE FROM captain_inspection_rules WHERE scope='session' AND target=OLD.id;
END;
CREATE TRIGGER captain_inspection_issue_removed AFTER DELETE ON issues BEGIN
 DELETE FROM captain_inspection_rules WHERE scope='issue' AND target=OLD.id;
END;
