-- One ledger. Legacy exact rules retain their IDs, decision fence and lifetime.
DROP VIEW captain_auto_inspection;
CREATE TABLE captain_resource_grants(
 id BLOB PRIMARY KEY NOT NULL,
 project BLOB NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
 scope TEXT NOT NULL CHECK(scope IN ('session','issue','project','decision')),
 target BLOB NOT NULL,
 code TEXT NOT NULL,
 decision TEXT NOT NULL,
 resource TEXT NOT NULL CHECK(json_valid(resource)),
 effect TEXT GENERATED ALWAYS AS (json_extract(resource,'$.type')) STORED NOT NULL
   CHECK(effect IN ('container','image','postgres','catalog')),
 source BLOB REFERENCES remediation_decisions(id) ON DELETE CASCADE,
 approved_version INTEGER,
 after_row INTEGER NOT NULL,
 expires INTEGER,
 CHECK(effect!='catalog' OR (source IS NOT NULL AND approved_version IS NOT NULL AND expires IS NOT NULL))
);
CREATE UNIQUE INDEX captain_exact_grant ON captain_resource_grants(project,code,decision,scope,target)
 WHERE effect!='catalog';
CREATE UNIQUE INDEX captain_schema_grant ON captain_resource_grants(project,scope,target,resource)
 WHERE effect='catalog';
INSERT INTO captain_resource_grants(id,project,code,decision,scope,target,resource,after_row)
 SELECT rule_id,project,code,decision,scope,target,recipe,after_row FROM captain_inspection_rules;
DROP TRIGGER captain_inspection_issue_closed;
DROP TRIGGER captain_inspection_session_removed;
DROP TRIGGER captain_inspection_issue_removed;
DROP TABLE captain_inspection_rules;

CREATE VIEW captain_auto_inspection AS
SELECT v.*,(SELECT r.resource FROM captain_resource_grants r JOIN remediation_decisions d ON d.id=v.decision_id
 WHERE r.effect!='catalog' AND (r.expires IS NULL OR r.expires>unixepoch()) AND r.project=v.project AND r.code=v.code AND r.decision=v.decision AND d.rowid>r.after_row
 AND r.target=CASE r.scope WHEN 'session' THEN v.session WHEN 'issue' THEN v.issue ELSE v.project END
 ORDER BY CASE r.scope WHEN 'session' THEN 1 WHEN 'issue' THEN 2 ELSE 3 END LIMIT 1) AS recipe
FROM captain_inspectable v
JOIN remediation_findings f ON f.issue=v.issue AND f.code=v.code
WHERE f.strategy='preflight' AND f.stalls=0 AND f.checks=0
AND NOT EXISTS (SELECT 1 FROM captain_inspections j WHERE j.decision_id=v.decision_id);

CREATE TRIGGER captain_resource_close AFTER UPDATE OF status_id ON issues
WHEN EXISTS(SELECT 1 FROM project_statuses WHERE id=NEW.status_id AND is_terminal=1)
BEGIN
 DELETE FROM captain_resource_grants WHERE (scope='issue' AND target=NEW.id) OR (scope='decision' AND source IN (SELECT id FROM remediation_decisions WHERE issue=NEW.id))
 OR (scope='session' AND target IN (SELECT s.id FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id WHERE iw.issue_id=NEW.id));
END;
CREATE TRIGGER captain_resource_removed AFTER DELETE ON sessions BEGIN
 DELETE FROM captain_resource_grants WHERE scope='session' AND target=OLD.id;
END;

CREATE TRIGGER captain_resource_issue_removed AFTER DELETE ON issues BEGIN
 DELETE FROM captain_resource_grants WHERE scope='issue' AND target=OLD.id;
END;
