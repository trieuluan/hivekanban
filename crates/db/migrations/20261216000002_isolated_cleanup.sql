-- Independent of issue deletion. Only server-generated run identifiers.
CREATE TABLE isolated_cleanup (
    id BLOB PRIMARY KEY NOT NULL,
    due INTEGER NOT NULL DEFAULT (unixepoch()+420)
);
ALTER TABLE plan_runs ADD COLUMN postgres_image TEXT;
