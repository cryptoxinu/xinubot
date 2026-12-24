-- What a turn of a conversation reads depends on its open session, and not on how old its thread is.

-- The last event before the newest reset. Nothing up to it belongs to the conversation any more; the sessions after it
-- carry the number on. A time would not do, as a reset and a message can have the same one.
ALTER TABLE sessions ADD COLUMN from_seq INTEGER NOT NULL DEFAULT 0;
-- The session that a model step is a part of. Null: a step that saves notes or writes a log, and one that kept nothing.
ALTER TABLE steps ADD COLUMN session_id TEXT;
-- The code that answered the message in the place of a model. Null: a model did, or nobody.
ALTER TABLE runs ADD COLUMN handled_by TEXT;

CREATE INDEX steps_by_session ON steps (session_id, id) WHERE session_id IS NOT NULL;
CREATE INDEX sessions_by_thread ON sessions (thread_id, session_no);
CREATE INDEX messages_by_run ON messages (run_id) WHERE run_id IS NOT NULL;
CREATE INDEX events_messages ON events (thread_id, seq) WHERE type = 'message.created';
CREATE INDEX cards_by_run ON cards (run_id) WHERE run_id IS NOT NULL;
-- What was refused as too long is looked for at the start of every run.
CREATE INDEX runs_too_long ON runs (thread_id, input_seq) WHERE state = 'failed' AND state_reason = 'context_too_long';
