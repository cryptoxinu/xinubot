import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';
import { LOCK } from './open.ts';
import type { LockSettings } from './ports.ts';

const FIRST: LockSettings = {
  ...{ rev: 0, isOn: true, idleMinutes: 15, pausesStanding: false },
};

export const lockSettings = (r: Reader): LockSettings => ({
  ...FIRST,
  ...readMeta<Partial<LockSettings>>(r, 'owner_lock', {}),
});

/** Whether the lock works at all: in this build, and by the owner's choice. One that nobody can read is off (R-708). */
export function isLockOn(r: Reader): boolean {
  if (!LOCK.open) return false;
  try {
    return lockSettings(r).isOn;
  } catch {
    return false;
  }
}

export const setLock = (
  t: Tx,
  { rev, isOn, idleMinutes, pausesStanding }: LockSettings,
  now: number,
): void => {
  const current = lockSettings(t);
  if (rev !== current.rev)
    throw new XinuError(
      'conflict',
      'The lock settings changed on another device. Review the latest settings.',
      { ...current },
    );
  writeMeta(t, 'owner_lock', { rev: rev + 1, isOn, idleMinutes, pausesStanding }, now);
};

/** What a request may do while the app is closed: it reads, and answers. */
export const HARMLESS = [
  'Reading and answering on your own paired phone or Mac: “what is on today”, “what did Anna write”.',
  'Notes, lists and drafts that a bot keeps for you and shows to nobody else.',
  'Stopping something: “stop”, “pause everything”, “that was not me”.',
];
export const GOES_ON = [
  'Routines and standing permissions that you signed before.',
  'Reminders and alarms.',
  'Rules of your home.',
  'A job that you ordered while the app was open goes on to its end.',
];
/** What still rings when the owner pauses routines. */
export const RINGS =
  'If you pause routines, scheduled work stops while Xinu Bot is closed on all your devices. Reminders and alarms still ring.';
