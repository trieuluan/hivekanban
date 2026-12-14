-- Legacy receipts have no recoverable exact target. Preserve them as history.
ALTER TABLE captain_inspections ADD COLUMN recipe TEXT;
CREATE INDEX captain_inspection_history ON captain_inspections(decision_id,session,version DESC);
DROP VIEW captain_discoverable;
CREATE VIEW captain_discoverable AS
SELECT v.*,p.name project_name,f.goal,f.strategy
FROM captain_inspectable v JOIN projects p ON p.id=v.project
JOIN remediation_findings f ON f.issue=v.issue AND f.code=v.code
WHERE v.decision_id IS NOT NULL
 AND coalesce(json_extract(f.inspection_plan,'$.version'),-1)<>v.version
 AND (SELECT count(*) FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id WHERE s.id=v.session)=1
 AND NOT EXISTS(SELECT 1 FROM captain_inspections j WHERE j.decision_id=v.decision_id AND
    j.state='running' AND j.started>unixepoch()-60)
 AND NOT EXISTS(SELECT 1 FROM captain_auto_inspection a WHERE a.decision_id=v.decision_id AND a.recipe IS NOT NULL);
