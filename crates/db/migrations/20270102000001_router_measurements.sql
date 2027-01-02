-- One stable event per execution. No prompts, diagnostics or credentials.
CREATE TABLE router_measurements (
 execution BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
 project BLOB REFERENCES router_clients(project) ON DELETE CASCADE,
 event BLOB NOT NULL UNIQUE, request TEXT, model TEXT, port INTEGER NOT NULL, captain INTEGER NOT NULL,
 invalid INTEGER NOT NULL, created INTEGER NOT NULL DEFAULT(unixepoch()),
 target TEXT, revision INTEGER NOT NULL DEFAULT 0, delivered INTEGER NOT NULL DEFAULT 0,
 attempts INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL DEFAULT 0
);

-- Re-evaluate evidence after completion, including later approval or withdrawal.
CREATE VIEW router_measurement_evidence AS
 SELECT m.execution,
 CASE
 WHEN m.invalid OR e.dropped OR w.archived OR e.run_reason!='codingagent' THEN NULL
 WHEN m.captain THEN CASE WHEN e.status='completed' AND w.kind='orchestrator'
   AND w.captain_project_id=m.project AND EXISTS(
   SELECT 1 FROM captain_acceptances a JOIN issues i ON i.id=a.issue
   WHERE a.turn=e.id AND a.captain=w.id AND i.project_id=m.project
     AND a.execution!=e.id AND unixepoch(i.completed_at)=a.accepted_at
 ) THEN 'acceptance:pass' END
 WHEN w.kind IS NOT NULL OR NOT EXISTS(
   SELECT 1 FROM issue_workspaces iw JOIN issues i ON i.id=iw.issue_id
   WHERE iw.workspace_id=w.id AND i.project_id=m.project
 ) OR EXISTS(
   SELECT 1 FROM issue_workspaces iw JOIN issues i ON i.id=iw.issue_id
   WHERE iw.workspace_id=w.id AND i.project_id!=m.project
 ) THEN NULL
 WHEN e.status='completed' AND EXISTS(
   SELECT 1 FROM issue_workspaces iw JOIN plan_versions p ON p.issue=iw.issue_id
   WHERE iw.workspace_id=w.id AND json_valid(p.decision) AND json_valid(p.snapshot)
     AND json_extract(p.decision,'$.action')='approve'
     AND replace(json_extract(p.snapshot,'$.execution'),'-','')=lower(hex(e.id))
     AND replace(json_extract(p.snapshot,'$.workspace'),'-','')=lower(hex(w.id))
 ) THEN 'owner:pass'
 WHEN NOT json_valid(v.report) OR NOT json_valid(v.config) THEN NULL
 WHEN json_extract(v.config,'$.enabled')=1
   AND json_type(v.report,'$.checks')='array' AND json_array_length(v.report,'$.checks')>0 THEN
   CASE WHEN e.status='completed' AND json_extract(v.report,'$.state')='passed'
    AND NOT EXISTS(SELECT 1 FROM json_each(v.report,'$.checks')
      WHERE CASE WHEN type='object' THEN json_extract(value,'$.state') END IS NOT 'passed') THEN 'test:pass'
   WHEN e.status='failed' AND json_extract(v.report,'$.state')='failed'
    AND EXISTS(SELECT 1 FROM json_each(v.report,'$.checks')
      WHERE CASE WHEN type='object' THEN json_extract(value,'$.state')='failed' AND json_extract(value,'$.confirmedFailure')=1 END)
    THEN 'test:fail' END
 END AS evidence
 FROM router_measurements m JOIN router_clients l ON l.project=m.project
 JOIN execution_processes e ON e.id=m.execution
 JOIN sessions s ON s.id=e.session_id JOIN workspaces w ON w.id=s.workspace_id
 LEFT JOIN verification_reports v ON v.execution_id=e.id AND v.workspace_id=w.id;
