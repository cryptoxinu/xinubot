import type { Reader } from '../engine/rows.ts';
import { readMeta, writeMeta } from '../gateway/meta.ts';
import type { Tx } from '../store/index.ts';
import type { LockSettings } from './ports.ts';

const FIRST: LockSettings = { idleMinutes: 15, alsoPin: false, passcode: false, pausesStanding: false };

export const lockSettings = (r: Reader): LockSettings => ({
  ...FIRST,
  ...readMeta<Partial<LockSettings>>(r, 'owner_lock', {}),
});

export const setLock = (
  t: Tx,
  { idleMinutes, alsoPin, passcode, pausesStanding }: LockSettings,
  now: number,
): void => {
  writeMeta(t, 'owner_lock', { idleMinutes, alsoPin, passcode, pausesStanding }, now);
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
/** What the switch "Pause these too" leaves alone. */
export const RINGS = 'Reminders and alarms still ring, also with “Pause these too”.';
