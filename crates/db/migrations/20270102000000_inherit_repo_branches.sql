-- Older clients copied every linked repo's default into project scratch.
-- Drop only copies that still match. A different branch is a project override.
-- This runs once so later explicit choices stay pinned even if Settings catches up.
UPDATE scratch
SET payload = json_set(payload, '$.data.repos', (
    SELECT json_group_array(json(entry.value))
    FROM json_each(scratch.payload, '$.data.repos') AS entry
    WHERE NOT EXISTS (
        SELECT 1 FROM repos r
        JOIN project_repos pr ON pr.repo_id = r.id AND pr.project_id = scratch.id
        WHERE hex(r.id) = upper(replace(json_extract(entry.value, '$.repo_id'), '-', ''))
          AND r.default_target_branch = json_extract(entry.value, '$.target_branch')
    )
))
WHERE scratch_type = 'PROJECT_REPO_DEFAULTS'
  AND CASE WHEN json_valid(payload) THEN json_type(payload, '$.data.repos') = 'array' ELSE 0 END
  AND NOT EXISTS (
      SELECT 1 FROM json_each(scratch.payload, '$.data.repos') WHERE type != 'object'
  );
