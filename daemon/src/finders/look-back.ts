import type { DigestItem, NoticedKind } from '@xinu/proto';
import { SPACES } from '../bots/names.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { MORNING as MORNING_CARD, type Section } from '../scheduler/brief.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { type Finds, isReady } from './book.ts';
import { countsOf, itemOf } from './first-look.ts';
import { isBeingLookedThrough } from './looked.ts';
import { IS_OPEN, findsWhere } from './rows.ts';
import type { Find } from './types.ts';
import { FIND, clockAt, plusDays } from './words.ts';
import { weigh, worthOf } from './worth.ts';

// The day and the week, looked back at and ahead (R-455, points 4 to 6). Code writes them out of what was noticed.

const SUNDAY = 7;
const WEEK = 7;
/** So many on one card. The rest stands in Today. */
const MOST = 7;
/** What begins before this hour of the next day is thought of on the evening before. */
const EARLY = 9;
/** Nothing is left to be done about these in an evening. */
const ONLY_TOLD: readonly NoticedKind[] = ['delivery', 'birthday'];

const dayNow = (r: Reader, now: number): { today: string; zone: string } => {
  const zone = ownerZone(r);
  return { today: dayOf(now, zone).name, zone };
};
const isSunday = (day: string): boolean => Temporal.PlainDate.from(day).dayOfWeek === SUNDAY;
const openIn = (r: Reader, space: string, now: number): Find[] =>
  findsWhere(r, `space = ? AND ${IS_OPEN} AND ends_at > ? ORDER BY ifnull(clock, ends_at), id`, [
    space,
    now,
  ]).filter((f) => isReady(f) && !isBeingLookedThrough(r, f.accountId));
const byWorth = (r: Reader, all: readonly Find[], now: number): Find[] => {
  const worth = new Map(all.map((f) => [f.id, worthOf(f, weigh(r, f, now).stage)]));
  const most = all.toSorted((a, b) => (worth.get(b.id) ?? 0) - (worth.get(a.id) ?? 0)).slice(0, MOST);
  return all.filter((f) => most.includes(f));
};
const line = (id: string, title: string, summary: string, section?: string): DigestItem => ({
  ...{ id, title, summary, source: { kind: FIND, ref: id }, asksOwner: false, actions: [] },
  ...(section === undefined ? {} : { section }),
});
/** What was told and then came to an end by a yes, or because code saw that it was done. */
const doneSince = (r: Reader, space: string, from: number): Find[] =>
  findsWhere(r, "space = ? AND state = 'closed' AND told_at IS NOT NULL AND over_at >= ? ORDER BY over_at", [
    space,
    from,
  ]);
/** What a card says, and every find of which a word is on it: its labels are theirs. */
interface Lines {
  items: DigestItem[];
  about: readonly Find[];
}
export const asSection = ({ items, about }: Lines): Section => ({
  items,
  accounts: [...new Set(about.flatMap((f) => f.labels.privateSources))],
});

/** For the morning card: what is due on this day, and what came since the last one and was not told by itself. */
export function morningLines(r: Reader, space: string, now: number, since: number): Lines {
  const { today, zone } = dayNow(r, now);
  const night = clockAt(plusDays(today, 1), 0, zone);
  const all = openIn(r, space, now).filter(
    (f) =>
      f.state !== 'yes' &&
      f.showsAt <= now &&
      ((f.clock !== null && f.clock < night) ||
        ((f.kind === 'change' || f.toldAt === null) && f.createdAt > since)),
  );
  const answers = findsWhere(
    r,
    "space=? AND kind='no_answer' AND state='closed' AND over_at > ? AND fields ->> 'closedBy' IS NOT NULL ORDER BY over_at DESC",
    [space, since],
  );
  const some = byWorth(r, [...answers, ...all], now);
  return {
    items: some.map((f) =>
      f.state === 'closed' ? line(f.id, f.fields.closedBy ?? f.title, f.title, 'Replies') : itemOf(f),
    ),
    about: some,
  };
}

/** For the card of a Sunday: what the week has settled, and what the next one brings. */
export function weekLines(r: Reader, space: string, now: number): Lines {
  const { today, zone } = dayNow(r, now);
  if (!isSunday(today)) return { items: [], about: [] };
  const done = doneSince(r, space, clockAt(plusDays(today, -WEEK), 0, zone));
  const end = clockAt(plusDays(today, WEEK + 1), 0, zone);
  const ahead = openIn(r, space, now).filter((f) => f.clock !== null && f.clock < end);
  const waits = openIn(r, space, now).filter((f) => f.clock === null && f.showsAt <= now);
  const some = byWorth(r, ahead, now);
  const left = ahead.length - some.length;
  return {
    items: [
      ...(done.length === 0 ? [] : [line('week:done', `Settled this week: ${countsOf(done)}`, titles(done))]),
      ...some.map((f) => itemOf(f)),
      ...(left === 0 ? [] : [line('week:more', `${left} more until next Sunday`, 'They stand in Today.')]),
      ...(waits.length === 0 ? [] : [line('week:waits', `Still open: ${countsOf(waits)}`, titles(waits))]),
    ],
    about: [...done, ...some, ...waits],
  };
}
const titles = (all: readonly Find[]): string => {
  const some = all.slice(0, 3).map((f) => f.title);
  return [...some, ...(all.length > some.length ? [`and ${all.length - some.length} more`] : [])].join(' · ');
};

/** On a Sunday without a morning card the week has a card of its own. */
export function putWeekCard(t: Tx, finds: Finds, now: number): void {
  const { today, zone } = dayNow(t, now);
  const from = clockAt(today, 0, zone);
  const came = t
    .prepare(
      'SELECT 1 AS n FROM deliveries WHERE delivered_at >= ? AND substr(dedupe_key, -length(?2)) = ?2 LIMIT 1',
    )
    .get([from, MORNING_CARD]);
  if (came !== undefined) return;
  for (const space of SPACES) {
    const lines = weekLines(t, space, now);
    putCard(t, finds, { ...lines, space, title: 'Your week', from: from - WEEK * 24 * 60 * 60_000, now });
  }
}

/**
 * An evening has a card only when it earns one: something of the day is still open, or something comes before the owner would
 * have looked in the morning.
 */
export function putEveningCard(t: Tx, finds: Finds, now: number): void {
  const { today, zone } = dayNow(t, now);
  const [from, night, early] = [
    clockAt(today, 0, zone),
    clockAt(plusDays(today, 1), 0, zone),
    clockAt(plusDays(today, 1), EARLY, zone),
  ];
  for (const space of SPACES) {
    const all = openIn(t, space, now).filter(
      (f) => f.state !== 'yes' && !ONLY_TOLD.includes(f.kind) && f.clock !== null && f.clock >= from,
    );
    const open = byWorth(
      t,
      all.filter((f) => (f.clock ?? 0) < night && f.kind !== 'meeting' && f.kind !== 'conflict'),
      now,
    );
    const next = byWorth(
      t,
      all.filter((f) => (f.clock ?? 0) >= night && (f.clock ?? 0) < early),
      now,
    );
    if (open.length + next.length === 0) continue;
    const done = doneSince(t, space, from);
    putCard(t, finds, {
      ...{ space, title: 'Before the day ends', from, now, about: [...open, ...next, ...done] },
      items: [
        ...open.map((f) => itemOf(f, 'Still open')),
        ...next.map((f) => itemOf(f, 'Tomorrow, early')),
        ...(done.length === 0
          ? []
          : [line('day:done', `Settled today: ${countsOf(done)}`, titles(done), 'Today')]),
      ],
    });
  }
}

function putCard(
  t: Tx,
  finds: Finds,
  o: Lines & { space: string; title: string; from: number; now: number },
): void {
  const threadId = o.items.length === 0 ? null : finds.talkOf(t, o.space);
  if (threadId === null) return;
  t.putCard({
    ...{ kind: 'digest', threadId, createdBy: 'engine' },
    labels: o.about.map((f) => f.labels).reduce(unionLabels, NONE),
    body: { title: o.title, range: { from: o.from, to: o.now, gaps: [] }, leftOut: 0, items: o.items },
  });
}
