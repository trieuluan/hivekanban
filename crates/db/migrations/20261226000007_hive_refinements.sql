-- Only automatic decisions can produce a descendant. Preserve the rejected proposal.
CREATE TABLE hive_refinements (
 parent BLOB PRIMARY KEY NOT NULL REFERENCES hive_changes(id) ON DELETE CASCADE,
 child BLOB UNIQUE REFERENCES hive_changes(id) ON DELETE CASCADE,
 depth INTEGER NOT NULL CHECK(depth BETWEEN 1 AND 3),
 strategy TEXT,
 diagnosis TEXT NOT NULL,
 CHECK((child IS NULL AND strategy IS NULL) OR
       (child IS NOT NULL AND depth <= 2 AND strategy IS NOT NULL))
);
