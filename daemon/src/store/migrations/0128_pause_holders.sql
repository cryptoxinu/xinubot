-- A pause has holders and not one owner (CHANGES 1366): `paused_by.<holder>` for each of owner, update, restart and power,
-- and work goes on when none is left. What stood in `paused_by` becomes the hold of the one who had asked for it. Of a
-- pause that is over nothing stays.
INSERT INTO meta (key, value, created_at)
SELECT
  'paused_by.' || CASE
    WHEN value IN ('update', 'rollback') THEN 'update'
    WHEN value IN ('restart', 'power') THEN value
    ELSE 'owner'
  END,
  value, created_at
FROM meta
WHERE key = 'paused_by' AND EXISTS (SELECT 1 FROM meta WHERE key = 'paused' AND value <> '0');
DELETE FROM meta WHERE key = 'paused_by';
