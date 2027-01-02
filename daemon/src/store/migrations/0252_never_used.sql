-- L70 (R-725). A copy of a person comes back only to a bot that nobody has used. This mark says so of itself, from the
-- first start on, and goes with the first thing that is kept. One that was in use before this had a device, or more.
INSERT INTO meta (key, value, created_at)
SELECT 'never_used', '1', 0
WHERE NOT EXISTS (SELECT 1 FROM devices)
  AND NOT EXISTS (SELECT 1 FROM messages)
  AND NOT EXISTS (SELECT 1 FROM accounts);
