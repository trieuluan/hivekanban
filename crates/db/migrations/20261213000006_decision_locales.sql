CREATE TABLE remediation_briefs (
  issue BLOB NOT NULL,
  code TEXT NOT NULL,
  locale TEXT NOT NULL CHECK(locale IN ('en','vi')),
  version INTEGER NOT NULL,
  source TEXT NOT NULL CHECK(source IN ('router','cli')),
  body TEXT NOT NULL,
  PRIMARY KEY(issue,code,locale),
  FOREIGN KEY(issue,code) REFERENCES remediation_findings(issue,code) ON DELETE CASCADE
);
