-- Which message has which file attached, so that a look at a file reads no message. A message is made and changed in
-- several places, so the database keeps this right by itself. Whoever makes `messages` anew makes the triggers anew too.
CREATE TABLE file_refs (
  sha256 TEXT NOT NULL,
  message_id TEXT NOT NULL,
  thread_id TEXT NOT NULL,
  -- As the message calls it.
  media_type TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (sha256, message_id)
) STRICT;
CREATE INDEX file_refs_by_message ON file_refs (message_id);

CREATE TRIGGER file_refs_new AFTER INSERT ON messages WHEN instr(NEW.blocks, '"blob"') > 0 BEGIN
  INSERT OR IGNORE INTO file_refs (sha256, message_id, thread_id, media_type, created_at)
  SELECT json_extract(b.value, '$.blob'), NEW.id, NEW.thread_id, json_extract(b.value, '$.mediaType'), NEW.created_at
  FROM json_each(NEW.blocks) b WHERE json_extract(b.value, '$.blob') IS NOT NULL;
END;
CREATE TRIGGER file_refs_changed AFTER UPDATE OF blocks ON messages BEGIN
  DELETE FROM file_refs WHERE message_id = OLD.id;
  INSERT OR IGNORE INTO file_refs (sha256, message_id, thread_id, media_type, created_at)
  SELECT json_extract(b.value, '$.blob'), NEW.id, NEW.thread_id, json_extract(b.value, '$.mediaType'), NEW.created_at
  FROM json_each(NEW.blocks) b WHERE json_extract(b.value, '$.blob') IS NOT NULL;
END;
CREATE TRIGGER file_refs_gone AFTER DELETE ON messages BEGIN
  DELETE FROM file_refs WHERE message_id = OLD.id;
END;

INSERT OR IGNORE INTO file_refs (sha256, message_id, thread_id, media_type, created_at)
SELECT json_extract(b.value, '$.blob'), m.id, m.thread_id, json_extract(b.value, '$.mediaType'), m.created_at
FROM messages m, json_each(m.blocks) b
WHERE instr(m.blocks, '"blob"') > 0 AND json_extract(b.value, '$.blob') IS NOT NULL;

-- The other places that show a file. A file that nobody has is looked for in all of them.
CREATE INDEX cards_by_file ON cards (json_extract(body, '$.blob')) WHERE kind = 'file';
CREATE INDEX drafts_by_text ON drafts (text_blob);
CREATE INDEX steps_by_result ON steps (result_blob) WHERE result_blob IS NOT NULL;
CREATE INDEX actions_by_payload ON actions (payload_blob);
CREATE INDEX sessions_by_prefix ON sessions (prefix_blob);
CREATE INDEX sessions_by_observation ON sessions (observation_blob) WHERE observation_blob IS NOT NULL;
