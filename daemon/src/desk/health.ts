import type { HealthComponent } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { BigPieces } from '../engine/types.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { INSIDE_DISK_LEAST } from './inside.ts';
import type { MacLife, MacState } from './lifecycle.ts';
import { type MacFacts, compareOs } from './precheck.ts';
import type { AlwaysReady, MacReady } from './ready.ts';
import type { CopyName } from './types.ts';
import { GB } from './room.ts';
import { SIZES, mostMemory } from './size.ts';

export const metaOf = (r: Pick<Tx, 'prepare'>, key: string): string | null => {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([key]);
  return row === undefined ? null : String(row['value']);
};
export const putMeta = (t: Tx, clock: Clock, key: string, value: string): void =>
  void t
    .prepare(
      `INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .run([key, value, clock.now()]);

const STATES: Readonly<Record<Exclude<MacState, 'not_configured'>, string>> = {
  off: 'Off. It holds no memory.',
  starting: 'It is starting.',
  awake: 'It is on.',
  resting: 'It rests, and is there within seconds.',
  stopping: 'It is shutting down.',
  failed: 'It did not start three times in a row. Choose Set Back in Xinu Host, at the Mac.',
};

/** What is the matter with its way to the internet. */
export const wayLines = (o: { isHomeUnknown: boolean; isHeld: boolean }): string[] => [
  ...(o.isHeld
    ? ['It did more on the internet than a person does, so its way out is closed until you let it go on.']
    : []),
  ...(o.isHomeUnknown
    ? [
        'Nobody can say now which address your home has on the internet, so that one is not kept from it. After a day it does not start.',
      ]
    : []),
];

const BEHIND_KEY = 'own_mac_os_behind';
const BEHIND_DAYS = 60;
/** Since when the macOS inside is older than the one of this Mac, by the day on which that was seen first. */
interface Behind {
  os: string;
  since: number;
}
/** Remembers it, or forgets it once they are the same. Nothing updates macOS inside a guest (R-225, point 6). */
export function sawOs(
  store: Store,
  clock: Clock,
  { guestOs, hostOs }: Pick<MacFacts, 'guestOs' | 'hostOs'>,
): void {
  // Nobody could say, as while its volume is closed. What was known stays.
  if (guestOs === null) return;
  const known = store.readTx(behind);
  const isBehind = compareOs(guestOs, hostOs) < 0;
  if (isBehind ? known?.os === guestOs : known === null) return;
  const now: Behind | null = isBehind ? { os: guestOs, since: clock.now() } : null;
  store.tx((t) => putMeta(t, clock, BEHIND_KEY, JSON.stringify(now)));
}
const behind = (r: Pick<Tx, 'prepare'>): Behind | null =>
  JSON.parse(metaOf(r, BEHIND_KEY) ?? 'null') as Behind | null;
/** For how many days it has been older. Null: it is not. */
export function daysBehind(r: Pick<Tx, 'prepare'>, clock: Clock): number | null {
  const known = behind(r);
  return known === null ? null : Math.max(0, Math.floor((clock.now() - known.since) / DAY_MS));
}

/** What Health knows beside the life of the guest. */
export interface AroundIt {
  /** What is the matter with its way out. */
  way: readonly string[];
  /** The owner has signed that a space has a Mac of its own. */
  isWanted: boolean;
  daysBehind: number | null;
}
/** Its line in Health. Without a guest there is nothing to say, nor of a closed volume that nobody uses. */
export function healthRows(
  life: MacLife,
  ready: MacReady,
  { way, isWanted, daysBehind: days }: AroundIt,
): HealthComponent[] {
  const { facts, state } = life;
  const row = (is: 'ok' | 'degraded', detail: string): HealthComponent[] => [
    { component: 'mac', title: "The bot's own Mac", state: is, detail },
  ];
  if (facts?.place === 'closed' && !isWanted) return [];
  if (facts?.place === 'closed')
    return row('degraded', 'Its volume is not open, so it does not start. Everything else works.');
  if (state === 'not_configured') return [];
  const about = facts === null ? [] : aboutIt(facts, life.attempt?.memoryMb ?? null, days);
  const why = life.lastFault === null ? [] : [`Why it was not there last time: ${life.lastFault}.`];
  if (state === 'failed') return row('degraded', [STATES[state], ...why, ...about].join(' '));
  const worst = [
    ...way,
    ...shortcomings(ready),
    ...why,
    ...(days !== null && days >= BEHIND_DAYS ? [OLD] : []),
  ];
  return worst.length > 0
    ? row('degraded', [...worst, ...about].join(' '))
    : row('ok', [STATES[state], ...about].join(' '));
}

const OLD =
  'Its macOS is 60 days behind the one on this Mac. Nothing updates it, so make it anew in Xinu Host at the Mac; the page there says what is lost.';

/** Its size, what it holds, its copies and its macOS, as they were seen last. */
function aboutIt(f: MacFacts, memoryMb: number | null, days: number | null): string[] {
  const live = (f.disk.liveHeld / GB).toFixed(1);
  const held =
    f.disk.volume === null
      ? `Its live files use ${live} GB of the disk`
      : `Its volume uses ${(f.disk.volume.used / GB).toFixed(1)} GB, including ${live} GB of live files`;
  const copies = f.disk.copies.map((c) => COPIES[c]).join(' and ');
  return [
    ...(memoryMb === null ? [] : [`It has ${memoryMb / 1024} GB of memory.`]),
    `${held}${copies === '' ? ', without a copy to go back to' : `, with a copy ${copies}`}.`,
    f.guestOs === null
      ? 'Nobody can say which macOS is in it.'
      : days === null
        ? `Its macOS is ${f.guestOs}.`
        : `Its macOS is ${f.guestOs}, older than the ${f.hostOs} of this Mac${days === 0 ? '' : ` for ${days} ${days === 1 ? 'day' : 'days'}`}.`,
  ];
}
const COPIES: Readonly<Record<CopyName, string>> = {
  setup: 'of how it was after the setup',
  before_run: 'from before the last run',
};

/** What is not as the owner wants it. */
function shortcomings(ready: MacReady): string[] {
  const { inside, waitsFor, wish } = ready;
  const diskFree = inside.last?.diskFreeBytes;
  return [
    ...(waitsFor === null
      ? []
      : [`It should be ready and waits: ${waitsFor.why}. It is tried again every minute.`]),
    ...(ready.isSmaller
      ? [
          `This Mac has no room for ${(wish?.memoryMb ?? 0) / 1024} GB now, so it runs with less. Each night it is tried again.`,
        ]
      : []),
    ...(ready.isLate ? ['It has not started anew for two weeks, as it was always in use at night.'] : []),
    ...(diskFree !== undefined && diskFree < INSIDE_DISK_LEAST
      ? ['Its own disk is nearly full. More memory would not help.']
      : inside.isShort
        ? ["The bot's Mac is short of memory."]
        : []),
  ];
}

const DAY_MS = 24 * 60 * 60_000;
const SHORT_DAYS_KEY = 'own_mac_short_days';
const SHORT_DAYS = 3;
const TOLD_EVERY_MS = 30 * DAY_MS;
const SMALL_CODE = 'own_mac_small';
/** On the third day of a week on which the guest was short of memory the owner gets one sentence, once a month. */
export function shortInside(t: Tx, clock: Clock, wish: AlwaysReady | null, room: BigPieces): void {
  const now = clock.now();
  const today = Math.floor(now / DAY_MS);
  const known = JSON.parse(metaOf(t, SHORT_DAYS_KEY) ?? '[]') as number[];
  if (known.includes(today)) return;
  // A clock that was ahead leaves no day that has not come yet.
  const week = [...known.filter((d) => d > today - 7 && d < today), today];
  putMeta(t, clock, SHORT_DAYS_KEY, JSON.stringify(week));
  const [largest] = SIZES;
  if (week.length < SHORT_DAYS || largest === undefined || wish?.memoryMb === largest.memoryMb) return;
  const there = t
    .prepare("SELECT 1 FROM cards WHERE json_extract(body, '$.code') = ? AND created_at > ? LIMIT 1")
    .get([SMALL_CODE, now - TOLD_EVERY_MS]);
  if (there !== undefined) return;
  const what = room.fitsForGood(mostMemory(largest))
    ? `Choose ${largest.memoryMb / 1024} GB for it in Xinu Host, at the Mac.`
    : 'This Mac has no room for that now.';
  putNotice(t, {
    code: SMALL_CODE,
    text: `The bot's Mac needs more memory for what you use it for. ${what}`,
  });
}
