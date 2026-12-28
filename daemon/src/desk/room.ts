import type { MacDisk, MacOp, MacSize } from './types.ts';

/** Sizes of a disk are decimal, as in the setup and in what macOS shows (R-560, point 6). */
export const GB = 1_000_000_000;
/** What all copies together may hold beyond the disk. */
export const COPIES_MOST = 8 * GB;
/** What a start leaves free on the start disk: the 100 GB of others, and 10 that they can take within minutes. */
export const START_DISK_KEEPS = 110 * GB;
/** An awake guest whose volume has less is shut down: a write that fails harms its disk. */
export const VOLUME_LEAST = 2 * GB;

/** What making a guest takes, as measured in E11. Apple's image is deleted when the guest stands. */
const IMAGE = 27 * GB;
const NEW_GUEST = 27 * GB;
/** The installer unpacks into the account's temp folder on the start disk. */
const UNPACKED = 9 * GB;

/** `xinu-vm` ends a making itself at `VOLUME_LEAST` and says why. This is for one that does not. */
export const MAKING_LEAST = 1 * GB;

/**
 * `growth`: what the files may still take, which is reserved with the start. `kept`: how much of it macOS keeps for their
 * volume already, so that the start disk does not lose it once more. `beside`: what goes to the start disk whatever
 * volume the files have. `drop`: this copy goes first, and then it is
 * measured again. `where`: which place is too small. `copies` means that they hold more than they may.
 */
export type Room =
  | { kind: 'fits'; growth: number; kept: number; beside: number }
  | { kind: 'drop'; copy: 'before_run' }
  | { kind: 'full'; where: 'volume' | 'start_disk' | 'copies'; have: number; need: number };

/**
 * What the copies hold beyond the disk. It is read from the volume, because a copy reports the blocks it shares as its own.
 * Undefined in the data folder, where others write too and nobody can say.
 */
const heldByCopies = (d: MacDisk): number | undefined =>
  d.volume === null ? undefined : Math.max(0, d.volume.used - d.liveHeld);

export function roomFor(op: MacOp, d: MacDisk, size: MacSize): Room {
  if (op === 'create') return fits(d, IMAGE + NEW_GUEST, UNPACKED);
  const held = heldByCopies(d) ?? 0;
  if (held > COPIES_MOST)
    return d.copies.includes('before_run')
      ? { kind: 'drop', copy: 'before_run' }
      : { kind: 'full', where: 'copies', have: held, need: COPIES_MOST };
  return fits(d, Math.max(0, size.diskBytes - d.liveHeld) + COPIES_MOST - held, 0);
}

/**
 * `beside` is taken from the start disk alone. A volume takes from the start disk too what it holds beyond its reserve. A size
 * that nobody knows is not enough.
 */
function fits(d: MacDisk, growth: number, beside: number): Room {
  if (d.volume !== null && !(d.volume.free >= growth))
    return { kind: 'full', where: 'volume', have: d.volume.free, need: growth };
  const kept = Math.min(growth, Math.max(0, (d.volume?.reserved ?? 0) - (d.volume?.used ?? 0)));
  const need = START_DISK_KEEPS + growth - kept + beside;
  if (!(d.startDiskFree >= need)) return { kind: 'full', where: 'start_disk', have: d.startDiskFree, need };
  return { kind: 'fits', growth, kept, beside };
}
