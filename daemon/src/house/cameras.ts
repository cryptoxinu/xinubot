import type { OwnerHouseCamera, OwnerHouseCameraSound } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { readPart } from './rows.ts';
import { changedPart } from './values.ts';

type Signed = OwnerHouseCamera | OwnerHouseCameraSound;

/**
 * The owner's signed word on one camera, by the name that they read (R-639): whether they may look at its picture, or
 * whether a look has sound. Each has a signature of its own. Sound goes off with the picture, so that a picture which is
 * switched on again later never brings sound along.
 */
export function switchCamera(t: Tx, { kind, part, name, on }: Signed, device: string, now: number): void {
  const row = readPart(t, part);
  if (row === null) throw new XinuError('not_found', 'no such part in the house');
  if (row.look === undefined) throw new XinuError('house_refused', 'this thing has no picture to show');
  if (row.name !== name) throw new XinuError('conflict', 'this thing has another name now');
  const isSound = kind === 'house_camera_sound';
  if (isSound && row.look.silent === true)
    throw new XinuError('house_refused', 'this camera is reached in a way that has no sound');
  if (isSound && on && !row.look.picture)
    throw new XinuError('conflict', 'the picture of this camera is off, and it has no sound without that');
  const [picture, sound] = isSound ? [row.look.picture, on] : [on, on && row.look.sound];
  t.prepare(
    `INSERT INTO house_cameras (part_id, rev, picture, sound, by_device, changed_at, created_at)
     VALUES (?1, 1, ?2, ?3, ?4, ?5, ?5)
     ON CONFLICT (part_id) DO UPDATE SET rev = rev + 1, picture = excluded.picture, sound = excluded.sound,
       by_device = excluded.by_device, changed_at = excluded.changed_at`,
  ).run([part, picture ? 1 : 0, sound ? 1 : 0, device, now]);
  changedPart(t, part);
}
