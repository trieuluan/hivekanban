-- Raw request data stays separate from the one-row-per-execution budget projection.
CREATE TABLE usage_events (
 execution BLOB NOT NULL REFERENCES execution_processes(id) ON DELETE CASCADE,
 request TEXT NOT NULL,
 source TEXT NOT NULL,
 route TEXT NOT NULL,
 billing TEXT NOT NULL, provider TEXT,
 model TEXT,
 input INTEGER, output INTEGER, cache_read INTEGER, cache_write INTEGER,
 estimate REAL, billed REAL, basis TEXT NOT NULL, savings REAL,
 native_session TEXT, cumulative REAL, cumulative_output INTEGER,
 PRIMARY KEY(execution,request)
);
CREATE INDEX usage_native_session ON usage_events(native_session) WHERE native_session IS NOT NULL;

-- Preserve unclassified amounts for audit. Never expose old cumulative totals as per-turn costs.
CREATE TABLE usage_replay (
 execution BLOB PRIMARY KEY REFERENCES execution_processes(id) ON DELETE CASCADE,
 original_cost REAL, state TEXT NOT NULL DEFAULT 'pending'
);
INSERT INTO usage_replay(execution,original_cost)
 SELECT e.id,u.cost FROM execution_processes e LEFT JOIN remediation_usage u ON u.execution=e.id
 WHERE e.run_reason='codingagent' AND e.status!='running';
UPDATE remediation_usage SET cost=NULL WHERE execution IN (SELECT execution FROM usage_replay);
