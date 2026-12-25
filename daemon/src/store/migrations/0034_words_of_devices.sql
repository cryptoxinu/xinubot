-- What a device said, by the device: the few words of one that is not the owner's are looked for among all of them (R-541).
CREATE INDEX messages_by_device ON messages (device_id) WHERE device_id IS NOT NULL;
CREATE INDEX cards_by_answer ON cards (resolved_by) WHERE resolved_by IS NOT NULL;
-- The runs of one talk, the newest first.
CREATE INDEX runs_by_thread ON runs (thread_id, created_at);
-- What was given to a talk by a run of another one.
CREATE INDEX runs_given ON runs (thread_id, created_at) WHERE parent_id IS NOT NULL;
