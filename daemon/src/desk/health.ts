import type { HealthComponent } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { BigPieces } from '../engine/types.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { INSIDE_DISK_LEAST } from './inside.ts';
import type { MacLife, MacState } from './lifecycle.ts';
import type { AlwaysReady, MacReady } from './ready.ts';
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
  failed: 'It did not start three times in a row. Choose Reset in Xinu Host, at the Mac.',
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

/** Its line in Health. Without a guest there is nothing to say. `way`: what is the matter with its way out. */
export function healthRows(life: MacLife, ready: MacReady, way: readonly string[] = []): HealthComponent[] {
  const { facts, state } = life;
  const row = (is: 'ok' | 'degraded', detail: string): HealthComponent[] => [
    { component: 'mac', title: "The bot's own Mac", state: is, detail },
  ];
  if (facts?.place === 'closed')
    return row('degraded', 'Its volume is not open, so it does not start. Everything else works.');
  if (state === 'not_configured') return [];
  if (state === 'failed') return row('degraded', STATES[state]);
  const worst = [...way, ...shortcomings(ready)];
  return worst.length > 0 ? row('degraded', worst.join(' ')) : row('ok', STATES[state]);
}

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
