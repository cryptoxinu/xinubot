-- 0204 left a version without a source where more than one take had given it, and then no device could see it.
-- Those takes say it all the same: one of them in a shared talk or a file makes it everybody's, and where all are
-- private to one device it is the first of them. Talks of two devices prove nothing, nor does one that is lost.
-- A value that waits is no proof that everybody may see it.
WITH given AS (
  SELECT k.item_id, k.version, k.how, k.created_at, k.rowid AS nr,
    coalesce(m.thread_id, c.thread_id, CASE WHEN f.source IS NOT NULL THEN '' END) AS thread
  FROM vault_takes k
  LEFT JOIN messages m ON m.id = k.source
  LEFT JOIN cards c ON c.id = k.source
  LEFT JOIN vault_files f ON f.source = k.source AND f.item_id = k.item_id
  WHERE k.how <> 'same'
), known AS (
  SELECT g.*, h.private_to AS owner, g.thread = '' OR (h.id IS NOT NULL AND h.private_to IS NULL) AS shared,
    g.thread = '' OR h.id IS NOT NULL AS found
  FROM given g LEFT JOIN threads h ON h.id = g.thread
)
UPDATE vault_versions AS v SET source_thread = coalesce(
  (SELECT k.thread FROM known k WHERE k.item_id = v.item_id AND k.version = v.version
     AND k.shared AND k.how IN ('new', 'version') ORDER BY k.created_at, k.nr LIMIT 1),
  (SELECT k.thread FROM known k WHERE k.item_id = v.item_id AND k.version = v.version
     AND k.owner IS NOT NULL AND (SELECT count(DISTINCT o.owner) = 1 AND min(o.found AND o.owner IS NOT NULL) = 1
       FROM known o WHERE o.item_id = v.item_id AND o.version = v.version)
     ORDER BY k.created_at, k.nr LIMIT 1)
)
WHERE v.source_thread IS NULL;
