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

-- What is left of the usage of a month once the detail of its runs has gone (R-274). An empty text stands for "none", so
-- that each kind of request has one row.
CREATE TABLE usage_months (
  -- As the owner's clock had it when the detail went: `2027-01`.
  month TEXT NOT NULL,
  -- The start of the month, or the last payment in advance to this provider since then: what is left of a payment counts
  -- from its own time on.
  from_at INTEGER NOT NULL,
  bot TEXT NOT NULL,
  space TEXT NOT NULL,
  source TEXT NOT NULL,
  automation TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  profile TEXT NOT NULL,
  -- The one device that is given the thread (R-127).
  private_to TEXT NOT NULL,
  requests INTEGER NOT NULL,
  input INTEGER NOT NULL,
  cached_read INTEGER NOT NULL,
  cache_write INTEGER NOT NULL,
  output INTEGER NOT NULL,
  cost_micro INTEGER NOT NULL,
  -- How many of the requests had an estimated cost, and how many were taken for free with what they would have cost.
  estimated INTEGER NOT NULL,
  assumed_free INTEGER NOT NULL,
  assumed_free_micro INTEGER NOT NULL,
  -- The greatest of all requests, by which the next one is reserved: input tokens for each byte, the share by which the
  -- cost passed what was reserved, and the cost of one search.
  most_tokens_a_byte REAL,
  most_overrun REAL,
  dearest_search_micro INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (month, from_at, bot, space, source, automation, provider, model, profile, private_to)
) STRICT;
CREATE INDEX usage_months_by_provider ON usage_months (provider, from_at);

-- When the detail of a run went. Empty: there is some, or nobody has looked yet.
ALTER TABLE runs ADD COLUMN detail_gone_at INTEGER;
-- When the last reference to a file went. It stays for a day after that.
ALTER TABLE blobs ADD COLUMN let_go_at INTEGER;
-- When the calls in the steps of a session that is over lost the arguments that their tools forget.
ALTER TABLE sessions ADD COLUMN args_gone_at INTEGER;
CREATE INDEX runs_with_detail ON runs (ended_at, id) WHERE ended_at IS NOT NULL AND detail_gone_at IS NULL;
CREATE INDEX reservations_by_run ON reservations (run_id);
CREATE INDEX audit_log_of_runs ON audit_log (n) WHERE salt <> '' AND kind IN (
  'decision', 'approval', 'dispatch', 'receipt', 'resolve', 'undo', 'send.reported', 'search');
