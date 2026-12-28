-- L41a, after its audit. A book on paper is named by the currency and the money that it began with, and neither changes
-- under it. Until now both were taken from the version in force, so another version wrote the past anew. Each row goes to
-- the book of the version that wrote it.
CREATE TABLE system_orders_new (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  -- As "USD 10000".
  book TEXT NOT NULL,
  intent TEXT NOT NULL,
  digest TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  instrument TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('buy', 'sell')),
  quantity INTEGER NOT NULL,
  limit_micro INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'filled', 'refused')),
  refusal TEXT,
  fill_micro INTEGER,
  cost_micro INTEGER,
  filled_at INTEGER,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug, book, intent)
) STRICT;
INSERT INTO system_orders_new (bot, slug, book, intent, digest, occurrence_id, instrument, side, quantity, limit_micro,
  state, refusal, fill_micro, cost_micro, filled_at, created_at)
SELECT o.bot, o.slug,
  ifnull((SELECT json_extract(v.manifest, '$.book.currency') || ' ' || json_extract(v.manifest, '$.book.startCash')
    FROM system_versions v WHERE v.bot = o.bot AND v.slug = o.slug AND v.digest = o.digest), ''),
  o.intent, o.digest, o.occurrence_id, o.instrument, o.side, o.quantity, o.limit_micro, o.state, o.refusal, o.fill_micro,
  o.cost_micro, o.filled_at, o.created_at
FROM system_orders o ORDER BY o.rowid;
DROP TABLE system_orders;
ALTER TABLE system_orders_new RENAME TO system_orders;

CREATE TABLE system_marks_new (
  bot TEXT NOT NULL,
  slug TEXT NOT NULL,
  book TEXT NOT NULL,
  instrument TEXT NOT NULL,
  -- A price, or a split or a dividend.
  kind TEXT NOT NULL CHECK (kind IN ('mark', 'split', 'dividend')),
  at INTEGER NOT NULL,
  -- Millionths of the currency. Of a split: so many new shares for `per` old ones, in whole numbers.
  micro INTEGER NOT NULL,
  per INTEGER NOT NULL DEFAULT 1000000 CHECK (per > 0),
  digest TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  -- The day of the owner on which it was kept.
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (bot, slug, book, instrument, kind, at)
) STRICT;
INSERT INTO system_marks_new (bot, slug, book, instrument, kind, at, micro, digest, occurrence_id, day, created_at)
SELECT m.bot, m.slug,
  ifnull((SELECT json_extract(v.manifest, '$.book.currency') || ' ' || json_extract(v.manifest, '$.book.startCash')
    FROM system_versions v WHERE v.bot = m.bot AND v.slug = m.slug AND v.digest = m.digest), ''),
  m.instrument, m.kind, m.at, m.micro, m.digest, m.occurrence_id, m.day, m.created_at
FROM system_marks m ORDER BY m.rowid;
DROP TABLE system_marks;
ALTER TABLE system_marks_new RENAME TO system_marks;

-- Who has put a version in force last: the key that signed for it, or the device on which it was kept with a tap. And
-- whether a device had a part in it that was never the owner's. Such a version is put in force by the owner's hand alone.
ALTER TABLE system_versions ADD COLUMN key_id TEXT;
ALTER TABLE system_versions ADD COLUMN device_id TEXT;
ALTER TABLE system_versions ADD COLUMN disowned INTEGER NOT NULL DEFAULT 0 CHECK (disowned IN (0, 1));
UPDATE system_versions SET key_id = (SELECT json_extract(s.authority, '$.keyId') FROM systems s
  WHERE s.bot = system_versions.bot AND s.slug = system_versions.slug AND s.digest = system_versions.digest);
-- One that was held for that reason already.
UPDATE system_versions SET disowned = 1 WHERE EXISTS (SELECT 1 FROM systems s WHERE s.bot = system_versions.bot
  AND s.slug = system_versions.slug AND s.digest = system_versions.digest AND s.state = 'held' AND s.reason = 'device');

-- For whom each system has been, for the history of its files: by the talk that it is of, and by those of its versions.
-- Null is everybody, and 0 a talk that is gone.
INSERT INTO meta (key, value, created_at)
SELECT 'system_audience:' || v.bot || '/' || v.slug,
  json_group_array(DISTINCT CASE WHEN v.thread_id IS NOT NULL AND h.id IS NULL THEN 0 ELSE h.private_to END),
  max(v.created_at)
FROM (SELECT bot, slug, thread_id, created_at FROM system_versions WHERE version IS NOT NULL
  UNION ALL SELECT bot, slug, thread_id, created_at FROM systems) v
LEFT JOIN threads h ON h.id = v.thread_id GROUP BY v.bot, v.slug;
