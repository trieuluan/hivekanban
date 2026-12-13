ALTER TABLE remediation_findings ADD COLUMN report_session BLOB;
ALTER TABLE remediation_decisions ADD COLUMN finding_version INTEGER;
ALTER TABLE remediation_decisions ADD COLUMN option_id TEXT;
ALTER TABLE remediation_decisions ADD COLUMN origin TEXT NOT NULL DEFAULT 'crew';
ALTER TABLE remediation_decisions ADD COLUMN session_id BLOB;
CREATE TABLE remediation_proposals (
    issue BLOB NOT NULL,
    code TEXT NOT NULL,
    version INTEGER NOT NULL,
    session_id BLOB NOT NULL,
    previous TEXT NOT NULL,
    brief TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now','subsec')),
    PRIMARY KEY (issue,code,version),
    FOREIGN KEY (issue,code) REFERENCES remediation_findings(issue,code) ON DELETE CASCADE
);
CREATE INDEX remediation_open_by_card ON remediation_findings(issue,code) WHERE kind!='PASS';
