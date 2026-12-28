-- X changes the id of an edited post. Keep just the order of its ids, so a reply claim still
-- covers every version after a purge or restart. The words and the author do not belong here.
CREATE TABLE x_post_versions (
  post_id TEXT PRIMARY KEY NOT NULL,
  original_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
CREATE INDEX x_post_history ON x_post_versions (original_id, revision);

-- Older drafts already carry the history that X returned with the question.
INSERT OR IGNORE INTO x_post_versions (post_id, original_id, revision, created_at)
SELECT v.value, d.context ->> '$.shown.versions[0]', v.key, d.created_at
FROM drafts d, json_each(d.context, '$.shown.versions') v
WHERE d.channel = 'x' AND json_type(d.context, '$.shown.versions') = 'array'
  AND json_array_length(d.context, '$.shown.versions') BETWEEN 2 AND 6
  AND NOT EXISTS (
    SELECT 1 FROM json_each(d.context, '$.shown.versions') bad
    WHERE bad.type <> 'text' OR length(bad.value) NOT BETWEEN 1 AND 20 OR bad.value GLOB '*[^0-9]*'
  );
