-- Commit the system notification with the Git outcome. Never replay historical confirmations.
ALTER TABLE pending_git_confirmations ADD COLUMN notice TEXT;
ALTER TABLE pending_git_confirmations ADD COLUMN notice_id BLOB;
ALTER TABLE pending_git_confirmations ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0;
CREATE INDEX captain_git_notices ON pending_git_confirmations(captain_workspace_id,captain_session_id)
WHERE notice_id IS NOT NULL;
