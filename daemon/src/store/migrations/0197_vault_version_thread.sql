-- An empty string means saved outside a talk. NULL means the talk cannot be identified.
ALTER TABLE vault_versions ADD COLUMN source_thread TEXT;

-- A repeat of the same value does not change where the version came from. Older direct
-- saves have no originating take. A take with a lost message or card stays unknown.
UPDATE vault_versions AS v SET source_thread = CASE
  WHEN NOT EXISTS (SELECT 1 FROM vault_takes k
    WHERE k.item_id = v.item_id AND k.version = v.version AND k.how <> 'same') THEN ''
  ELSE (
    SELECT coalesce(m.thread_id, c.thread_id, CASE WHEN f.source IS NOT NULL THEN '' END)
    FROM vault_takes k LEFT JOIN messages m ON m.id = k.source LEFT JOIN cards c ON c.id = k.source
      LEFT JOIN vault_files f ON f.source = k.source AND f.item_id = k.item_id
    WHERE k.item_id = v.item_id AND k.version = v.version AND k.how <> 'same'
    ORDER BY k.created_at, k.rowid LIMIT 1
  )
END;
