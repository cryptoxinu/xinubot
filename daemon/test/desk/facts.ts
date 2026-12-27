import type { MacFacts } from '../../src/desk/precheck.ts';
import { GB } from '../../src/desk/room.ts';
import type { MacDisk } from '../../src/desk/types.ts';

/** What the setup keeps for the bot's own Mac. */
export const VOLUME = 130 * GB;

/** The first day of a guest on its own volume: 27 GB on disk, and the copy of the set-up shares all of them. */
export const newGuest = (o: Partial<MacDisk> = {}): MacDisk => ({
  startDiskFree: 200 * GB,
  volume: { used: 27 * GB, free: VOLUME - 27 * GB },
  liveHeld: 27 * GB,
  copies: ['setup'],
  ...o,
});

/** Everything as it should be before a start. */
export const readyFacts = (o: Partial<MacFacts> = {}): MacFacts => ({
  role: 'operator',
  licenceAt: 1,
  space: 'work',
  guestSpace: 'work',
  isAwake: false,
  isMakingOpen: true,
  isEnabled: true,
  readyMb: null,
  hostMemoryMb: 48 * 1024,
  place: 'open',
  disk: newGuest(),
  hostOs: '27.0',
  imageOs: '27.0',
  guestOs: '27.0',
  guestFits: true,
  shares: [],
  ...o,
});
