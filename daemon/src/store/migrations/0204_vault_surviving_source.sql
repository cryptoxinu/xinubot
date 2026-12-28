-- Put Back used to promote the next take without moving the version's source.
-- Only the promoted take establishes the current source. A direct save can have
-- repeats but no originating take, so leave it alone. A lost source stays unknown.
UPDATE vault_versions AS v SET source_thread = (
  SELECT CASE WHEN count(*) = 1 THEN coalesce(m.thread_id, c.thread_id, CASE WHEN f.source IS NOT NULL THEN '' END) END
  FROM vault_takes k
  LEFT JOIN messages m ON m.id = k.source
  LEFT JOIN cards c ON c.id = k.source
  LEFT JOIN vault_files f ON f.source = k.source AND f.item_id = k.item_id
  WHERE k.item_id = v.item_id AND k.version = v.version AND k.how <> 'same'
)
WHERE EXISTS (
  SELECT 1 FROM vault_takes k
  WHERE k.item_id = v.item_id AND k.version = v.version AND k.how <> 'same'
);

-- Look up the original talks without scanning the conversation log on every read.
CREATE INDEX events_vault_saves ON events (json_extract(payload, '$.chip.item'), json_extract(payload, '$.version'))
  WHERE type = 'vault.saved';
