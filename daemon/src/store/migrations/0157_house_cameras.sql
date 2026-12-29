-- Of which cameras the owner may look at the picture, and of which a look has sound too: each with a signature of its own
-- (R-639). No picture and no sound is in any table. Without a row a camera is off.
CREATE TABLE house_cameras (
  part_id TEXT PRIMARY KEY NOT NULL REFERENCES house_parts ON DELETE CASCADE,
  -- Rises with every change of the camera and of its switches. A look names the one that its tile was drawn with.
  rev INTEGER NOT NULL CHECK (rev > 0),
  picture INTEGER NOT NULL CHECK (picture IN (0, 1)),
  sound INTEGER NOT NULL CHECK (sound IN (0, 1)),
  by_device TEXT NOT NULL,
  changed_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  CHECK (sound = 0 OR picture = 1)
) STRICT;

-- Whoever changes a thing or puts it somewhere else, no tile that was drawn before opens a look at it.
CREATE TRIGGER house_cameras_of_part AFTER UPDATE OF device_id, name, runs, kind, abilities, limits ON house_parts
WHEN old.device_id IS NOT new.device_id OR old.name IS NOT new.name OR old.runs IS NOT new.runs
  OR old.kind IS NOT new.kind OR old.abilities IS NOT new.abilities OR old.limits IS NOT new.limits
BEGIN
  UPDATE house_cameras SET rev = rev + 1 WHERE part_id = new.id;
END;
CREATE TRIGGER house_cameras_of_device
AFTER UPDATE OF link_id, account_id, driver, ref, maker, model, room_id, kind ON house_devices
WHEN old.link_id IS NOT new.link_id OR old.account_id IS NOT new.account_id OR old.driver IS NOT new.driver
  OR old.ref IS NOT new.ref OR old.maker IS NOT new.maker OR old.model IS NOT new.model
  OR old.room_id IS NOT new.room_id OR old.kind IS NOT new.kind
BEGIN
  UPDATE house_cameras SET rev = rev + 1
  WHERE part_id IN (SELECT id FROM house_parts WHERE device_id = new.id);
END;
