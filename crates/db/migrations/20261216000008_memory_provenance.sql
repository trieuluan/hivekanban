-- Preserve existing content exactly. The old writer could clip at 1000 chars.
ALTER TABLE project_memories ADD COLUMN possibly_clipped INTEGER NOT NULL DEFAULT 0;
UPDATE project_memories SET possibly_clipped=1 WHERE length(content)=1000;
CREATE TABLE memory_versions (
 version INTEGER PRIMARY KEY AUTOINCREMENT,
 memory BLOB NOT NULL REFERENCES project_memories(id) ON DELETE CASCADE,
 slug TEXT NOT NULL, category TEXT NOT NULL, content TEXT NOT NULL, rationale TEXT,
 source TEXT NOT NULL, status TEXT NOT NULL, inject_mode TEXT NOT NULL, recorded TEXT NOT NULL
);
CREATE INDEX memory_versions_by_id ON memory_versions(memory,version);
INSERT INTO memory_versions(memory,slug,category,content,rationale,source,status,inject_mode,recorded)
 SELECT id,slug,category,content,rationale,source,status,inject_mode,updated_at FROM project_memories;
CREATE TRIGGER memory_version_insert AFTER INSERT ON project_memories
BEGIN
 INSERT INTO memory_versions(memory,slug,category,content,rationale,source,status,inject_mode,recorded)
 VALUES(NEW.id,NEW.slug,NEW.category,NEW.content,NEW.rationale,NEW.source,NEW.status,NEW.inject_mode,NEW.updated_at);
END;
CREATE TRIGGER memory_version_update AFTER UPDATE ON project_memories
BEGIN
 INSERT INTO memory_versions(memory,slug,category,content,rationale,source,status,inject_mode,recorded)
 VALUES(NEW.id,NEW.slug,NEW.category,NEW.content,NEW.rationale,NEW.source,NEW.status,NEW.inject_mode,NEW.updated_at);
END;
