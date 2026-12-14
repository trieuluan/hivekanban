-- Discovery is advisory. It cannot issue, renew or spend a grant.
CREATE TABLE captain_runtime (
  decision_id BLOB PRIMARY KEY REFERENCES remediation_decisions(id) ON DELETE CASCADE,
  session BLOB NOT NULL,
  version INTEGER NOT NULL,
  checked INTEGER NOT NULL DEFAULT 0,
  next_check INTEGER NOT NULL DEFAULT 0,
  snapshot TEXT,
  wakes INTEGER NOT NULL DEFAULT 0,
  lease BLOB
);
CREATE TABLE captain_runtime_events (
  decision_id BLOB REFERENCES captain_runtime(decision_id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  PRIMARY KEY(decision_id,fingerprint)
);
CREATE VIEW captain_discoverable AS
SELECT v.*,p.name project_name,f.goal,f.strategy
FROM captain_inspectable v JOIN projects p ON p.id=v.project
JOIN remediation_findings f ON f.issue=v.issue AND f.code=v.code
WHERE v.decision_id IS NOT NULL
 AND coalesce(json_extract(f.inspection_plan,'$.version'),-1)<>v.version
 AND (SELECT count(*) FROM issue_workspaces iw JOIN sessions s ON s.workspace_id=iw.workspace_id WHERE s.id=v.session)=1
 AND NOT EXISTS(SELECT 1 FROM captain_inspections j WHERE j.decision_id=v.decision_id AND
    ((j.state='running' AND j.started>unixepoch()-60) OR (j.state='observed' AND j.started>unixepoch()-600)))
 AND NOT EXISTS(SELECT 1 FROM captain_auto_inspection a WHERE a.decision_id=v.decision_id AND a.recipe IS NOT NULL);

