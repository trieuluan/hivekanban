-- The offline preview contract embeds its assets in the HTML. Keep the exact
-- payload together with the issue snapshot, independent of log retention.
CREATE TABLE plan_versions (
    issue BLOB NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    snapshot TEXT NOT NULL,
    markdown TEXT NOT NULL,
    mockup TEXT,
    notes TEXT,
    captain_note TEXT,
    decision TEXT,
    published_at TEXT NOT NULL DEFAULT (datetime('now','subsec')),
    PRIMARY KEY(issue, version)
);

-- Bound the claim lifetime so an interrupted stop can be retried.
CREATE TABLE plan_stop_claims (
    issue BLOB PRIMARY KEY REFERENCES issues(id) ON DELETE CASCADE,
    token BLOB NOT NULL,
    expires INTEGER NOT NULL
);
