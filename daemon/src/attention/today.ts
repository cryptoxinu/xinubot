import type { CardRecord, DigestItem, HeldBackRow, Today, TodayPart, TodayRow } from '@xinu/proto';
import { SPACES, SPACE_NAMES } from '../bots/names.ts';
import type { Reader } from '../engine/rows.ts';
import { noticingLimits } from '../runtime/plan-leaves.ts';
import { FIND } from '../finders/words.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { lastOwnerAct } from '../gateway/owner-act.ts';
import type { Visibility } from '../gateway/private.ts';
import type { Composed } from '../scheduler/brief.ts';
import type { Reminders } from '../scheduler/reminders.ts';
import { findAutomation } from '../scheduler/rows.ts';
import { cardRecord, cardWaits } from '../store/index.ts';
import { heldBack } from './held.ts';
import { doneTodayWords } from '../outbound/activity.ts';
import { asToday, registeredRows } from './today-parts.ts';

/** The item that stands for a card which is no list, as the morning card names it. */
const WHOLE_CARD = 'card';

export interface TodayInput {
  now: number;
  seen: Visibility;
  reminders: Pick<Reminders, 'list'>;
  /** What the morning card would hold now, asked before the transaction. */
  brief: Composed;
  failed: (name: string, e: unknown) => void;
}

/** The day, put together by code from what is there already. No model writes any of it, and it changes nothing. */
export function todayOf(r: Reader, o: TodayInput): Today {
  const { now, seen } = o;
  const more = (part: Parameters<typeof registeredRows>[0]): TodayRow[] =>
    registeredRows(part, { r, now, seen, failed: o.failed });
  const day = dayOf(now, ownerZone(r));
  const coming = comingOf(r, o);
  const open = openCards(r).filter((c) => seen.card(c));
  const ofToday = coming.filter((x) => (x.at ?? 0) < day.to);
  const parts: TodayPart[] = [
    { name: 'needs_you', rows: needsYou(open) },
    { name: 'now', rows: more('now').toSorted(byTime) },
    { name: 'due', rows: [...cameOf(r, open), ...[...ofToday, ...more('due')].toSorted(byTime)] },
    { name: 'coming', rows: more('coming').toSorted(byTime) },
    { name: 'people', rows: more('people') },
    { name: 'prepared', rows: more('prepared') },
    ...SPACES.map((space): TodayPart => ({ name: 'space', space, rows: gatheredFor(r, space, o.brief) })),
    {
      name: 'done',
      rows: [
        ...noticingLimits(r, now).map(({ account, title, detail }): TodayRow => ({
          id: `noticing:${account}`,
          kind: 'done',
          title,
          why: detail,
          actions: [],
          more: [],
        })),
        ...doneToday(r, day, seen),
      ],
    },
    { name: 'held_back', rows: heldToday(r, day, o) },
  ];
  return asToday(now, parts, coming.find((x) => (x.at ?? 0) >= day.to) ?? null);
}
/** What has no time stands behind what has one. */
const byTime = (a: TodayRow, b: TodayRow): number => (a.at ?? Infinity) - (b.at ?? Infinity) || 0;

/** What waits for an answer, as one count that opens the inbox. A reminder that came has a row of its own below. */
function needsYou(open: readonly CardRecord[]): TodayRow[] {
  const n = open.filter((c) => cardWaits(c) && c.kind !== 'reminder').length;
  if (n === 0) return [];
  const title = n === 1 ? 'One thing waits for your answer' : `${n} things wait for your answer`;
  return [{ id: 'inbox', kind: 'inbox', title, actions: ['open'], more: [], on: { screen: 'inbox' } }];
}
const openCards = (r: Reader): CardRecord[] =>
  r
    .prepare(
      `SELECT cards.* FROM cards JOIN threads ON threads.id = cards.thread_id
       WHERE state = 'open' AND archived_at IS NULL ORDER BY cards.created_at, cards.id`,
    )
    .all()
    .map(cardRecord);
const isPrivate = (r: Reader, threadId: string): { private?: true } =>
  r.prepare('SELECT 1 AS n FROM threads WHERE id = ? AND private_to IS NOT NULL').get([threadId]) ===
  undefined
    ? {}
    : { private: true };

/** Reminders that have come and that nobody has answered, the oldest first. */
const cameOf = (r: Reader, open: readonly CardRecord[]): TodayRow[] =>
  open.flatMap((c) => {
    if (c.kind !== 'reminder') return [];
    const { bot, slug, firingId, text, dueAt, every } = c.body;
    return [
      {
        ...{ id: c.id, kind: 'reminder', title: text, at: dueAt, ...isPrivate(r, c.threadId) },
        ...(every === undefined ? {} : { why: every }),
        ...{ actions: ['done', '1h'], more: [] },
        on: { cardId: c.id, threadId: c.threadId, bot, slug, firingId },
      },
    ];
  });

/** The next time of each reminder that this device may see and that nothing holds, the nearest first. */
function comingOf(r: Reader, { now, seen, reminders }: TodayInput): TodayRow[] {
  const bots = r
    .prepare("SELECT DISTINCT bot FROM automations WHERE enabled = 1 AND substr(slug, 1, 2) = 'r-'")
    .all([])
    .map((x) => String(x['bot']));
  return bots
    .flatMap((bot) =>
      reminders.list(r, bot, SPACES).flatMap(({ slug, text, nextAt, every, held }): TodayRow[] => {
        const s = findAutomation(r, { bot, slug });
        const threads = [s?.threadId, s?.originThread].filter((x) => typeof x === 'string');
        if (nextAt === null || nextAt <= now || held !== undefined) return [];
        if (!threads.every((x) => seen.thread(x))) return [];
        return [
          {
            ...{ id: `rem:${bot}/${slug}`, kind: 'reminder', title: text, at: nextAt },
            ...(threads.some((x) => isPrivate(r, x).private === true) ? { private: true } : {}),
            ...(every === undefined ? {} : { why: every }),
            // Done or an hour from now is for one that has come. This one is opened, to be moved or ended.
            ...{ actions: ['open'], more: [], on: { bot, slug, ...inThread(s?.originThread) } },
          },
        ];
      }),
    )
    .toSorted(byTime);
}
const inThread = (threadId: string | null | undefined): { threadId?: string } =>
  typeof threadId === 'string' ? { threadId } : {};

/** What was gathered in a space for the morning card and has not been told: the same items, so the two never disagree. */
const gatheredFor = (r: Reader, space: string, { card }: Composed): TodayRow[] =>
  card.items
    // What was noticed stands in the parts above.
    .filter((i) => spaceOf(i) === space && i.source.kind !== FIND)
    .map((i) => {
      const row = { id: i.id, kind: i.source.kind, title: i.title, why: i.summary };
      const [, cardId, itemId] = /^(crd_[^/]+)\/(.+)$/s.exec(i.id) ?? [];
      // One that is on no card yet, as a meeting, has nothing that a tap could open.
      if (cardId === undefined || itemId === undefined) return { ...row, actions: [], more: [] };
      const on = { cardId, ...inThread(threadOf(r, cardId)) };
      // A result that is a card of its own is opened. Only an item among several can be put away.
      if (itemId === WHOLE_CARD) return { ...row, actions: ['open'], more: ['less'], on };
      const actions = i.actions.filter((a) => a !== 'draft_reply').slice(0, 2);
      return { ...row, actions, more: ['less'], on: { ...on, itemId } };
    });
const threadOf = (r: Reader, cardId: string): string | null => {
  const id = r.prepare('SELECT thread_id FROM cards WHERE id = ?').get([cardId])?.['thread_id'];
  return typeof id === 'string' ? id : null;
};
/** The heading of an item begins with its space. What has none is about all of them, and stands with the owner's own. */
const spaceOf = ({ section }: DigestItem): string =>
  SPACES.find((space) => section?.startsWith(`${SPACE_NAMES[space] ?? space} · `) === true) ?? 'personal';

/**
 * One line for the work that was done without being asked for (R-156, point 6): today, or since the last sign of the owner
 * when that was before today, so that who opens the app after a while sees what went on (R-707). A separate line says what went outside today.
 */
function doneToday(r: Reader, day: { from: number; to: number }, seen: Visibility): TodayRow[] {
  const from = Math.min(day.from, lastOwnerAct(r) ?? day.from);
  const n = r
    .prepare(
      `SELECT a.thread_id, a.origin_thread FROM occurrences o JOIN automations a ON a.bot = o.bot AND a.slug = o.automation
       WHERE o.state = 'done' AND o.ended_at >= ? AND o.ended_at < ? AND substr(a.slug, 1, 2) <> 'r-'`,
    )
    .all([from, day.to])
    .filter((x) =>
      [x['thread_id'], x['origin_thread']].every((id) => typeof id !== 'string' || seen.thread(id)),
    ).length;
  const title = `${n === 1 ? 'One piece of work was' : `${n} pieces of work were`} done by itself ${from < day.from ? 'since you were last here' : 'today'}`;
  const acts = doneTodayWords(r, day, seen);
  return [
    ...(n === 0 ? [] : [{ id: 'done', kind: 'done', title, actions: [], more: [] }]),
    ...(acts === null
      ? []
      : [
          {
            ...{ id: 'activity', kind: 'done', title: acts, actions: ['open' as const], more: [] },
            on: { screen: 'activity' as const },
          },
        ]),
  ];
}
/** The last line: how much made no sound, with the list behind it (R-441). */
function heldToday(r: Reader, day: { from: number }, { now, seen }: TodayInput): TodayRow[] {
  // What went into the morning card stands above, under its space.
  const isHidden = (x: HeldBackRow): boolean => x.at >= day.from && x.reason !== 'bundled';
  const n = heldBack(r, { now, days: 1, seen }).filter(isHidden).length;
  if (n === 0) return [];
  const title = n === 1 ? 'One thing was held back today' : `${n} things were held back today`;
  return [
    { id: 'held_back', kind: 'held_back', title, actions: ['open'], more: [], on: { screen: 'held_back' } },
  ];
}
