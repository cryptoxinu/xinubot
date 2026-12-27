-- For whom a mandate is: the one device whose private talk asked for it, or NULL for all of the owner's devices.
ALTER TABLE mandates ADD COLUMN private_to TEXT;
UPDATE mandates SET private_to = (
  SELECT h.private_to FROM mandate_drafts d JOIN runs o ON o.id = d.run_id JOIN threads h ON h.id = o.thread_id
  WHERE d.mandate_id = mandates.id AND d.state = 'accepted' AND h.private_to IS NOT NULL
  ORDER BY d.created_at, d.id LIMIT 1)
WHERE everyday = 0;

-- "From now on" has one sheet to add to, for the shared talks of a bot and for the private ones of each device.
DROP INDEX mandates_everyday;
CREATE UNIQUE INDEX mandates_everyday ON mandates (bot, space, ifnull(private_to, ''))
  WHERE everyday = 1 AND state IN ('in_force', 'suspended');
