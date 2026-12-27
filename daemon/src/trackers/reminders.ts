import type { DigestItem, Json, JsonObject, Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Trigger } from '../scheduler/automation.ts';
import type { JobOutput, JobParts, JobRunner } from '../scheduler/registries.ts';
import { findAutomation } from '../scheduler/rows.ts';
import { bareKey } from '../scheduler/triggers/kinds.ts';
import type { FoundFiring, Look, TriggerSource } from '../scheduler/triggers/port.ts';
import type { Store } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { changeLines, isNews, nameOf } from './deadlines.ts';
import { TRIPS } from './domains.ts';
import { dayWords } from './gaps.ts';
import { labelsOfRows, sourceOf } from './query.ts';
import { findCollection, findRow, liveRows, maySee, revisionsOf } from './rows.ts';
import { type Segment, type When, dayOfWhen, hourOfWhen, segmentOf, whenOf as timeOf } from './segments.ts';
import type { Ask, Values } from './types.ts';
import { momentOf } from './values.ts';

// The two reminders of a rented car (rule 28), and the word about a change of something that begins soon (rule 25). No model
// has a part in any of it. An event names rows and nothing else, and what is said is read again when it is said.

export const REMINDERS = 'car-reminders';
export const REMIND_JOB = 'trips.remind';
const HOUR_MS = 60 * 60_000;
const BEFORE_MS = { pickup: 24 * HOUR_MS, return: 3 * HOUR_MS } as const;
const SOON_MS = 48 * HOUR_MS;
const EVERY_MINUTES = 60;
type Side = keyof typeof BEFORE_MS;
type ByEvent = Extract<Trigger, { kind: 'event_source' }>;

/** `from`: the last look. `next`: the first reminder that lies ahead. */
interface State {
  from: number;
  next: number | null;
}
interface Due {
  key: string;
  at: number;
  event: number;
}
const whenOf = (s: Segment, side: Side): When | null => (side === 'pickup' ? s.start : s.end);
const carKey = (id: string, side: Side, event: number): string =>
  `car:${id}:${side}:${new Date(event).toISOString()}`;

function duesOf(s: Segment): Due[] {
  if (s.kind !== 'car' || s.status === 'cancelled') return [];
  return (['pickup', 'return'] as const).flatMap((side) => {
    const when = whenOf(s, side);
    if (when === null) return [];
    const event = momentOf(when);
    return [{ key: carKey(s.id, side, event), at: event - BEFORE_MS[side], event }];
  });
}

/** What was there before this revision, as far as it changed when or whether something takes place. */
const isOfTime = (v: Values | null): v is Values =>
  v !== null && ['start', 'end', 'service', 'start_place', 'end_place', 'status'].some((f) => f in v);
const startIn = (v: Values): When | null => timeOf(v['start']);
const isSoon = (when: When | null, at: number): boolean => {
  const ahead = when === null ? -1 : momentOf(when) - at;
  return ahead > 0 && ahead <= SOON_MS;
};
/** The changes since then of what begins within two days, or began so soon before it was moved. */
function changedSoon(r: Reader, s: Segment, from: number): string[] {
  return revisionsOf(r, s.id)
    .filter((x) => x.at > from && isNews(x) && isOfTime(x.after))
    .filter((x) => isSoon(s.start, x.at) || isSoon(startIn(x.before ?? {}), x.at))
    .map((x) => `soon:${s.id}:${x.rev}`);
}
interface Open {
  id: string;
  asks: Ask[];
}
/** What waits for the owner about these rows. */
function openAsks(r: Reader, space: string, since = -1): Open[] {
  return r
    .prepare(
      `SELECT id, change FROM proposals
       WHERE kind = 'tracker_field' AND state = 'open' AND target = ? AND created_at > ? ORDER BY id`,
    )
    .all([`${space}/${TRIPS}`, since])
    .map((x) => ({ id: String(x['id']), asks: (JSON.parse(String(x['change'])) as { asks: Ask[] }).asks }));
}
const isAsked = (x: Open, id: string): boolean => x.asks.some((a) => a.recordId === id);
/** What the row would be with it. */
const withAsks = (s: Segment, x: Open): When | null => {
  const start = x.asks.find((a) => a.recordId === s.id && a.field === 'start')?.after;
  return start === undefined ? s.start : startIn({ start });
};

/** Finds what the owner has to hear about now. The hours before a car follow its row: a moved one has new ones. */
export function reminderSource(p: { clock: Clock; store: () => Store }): TriggerSource<ByEvent> {
  const segments = (r: Reader, space: string): Segment[] =>
    liveRows(r, { space, slug: TRIPS }).map(segmentOf);
  return {
    everyMinutes: () => EVERY_MINUTES,
    check(_, w) {
      if (w.a.job?.runner !== REMIND_JOB)
        throw new XinuError('invalid_argument', 'this starts nothing but the reminders of trips', {
          field: 'trigger',
        });
    },
    describe: () =>
      '24 hours before a rented car is picked up, 3 hours before it goes back, and when something of the next two days is moved',
    nextAt: (_, state) => (state as unknown as State | null)?.next ?? null,
    poll(w, given): Promise<Look> {
      const now = p.clock.now();
      // A booking that is learned late is told at once, and so is one that was there before this was switched on.
      const from = (given as unknown as State | null)?.from ?? now;
      return Promise.resolve(
        p.store().readTx((r): Look => {
          const foundCollection = findCollection(r, w.space, TRIPS);
          const c = foundCollection !== null && maySee(r, foundCollection, w.bot) ? foundCollection : null;
          const all = c === null ? [] : segments(r, w.space);
          const dues = all.flatMap(duesOf);
          const open = c === null ? [] : openAsks(r, w.space, from);
          const found = [
            ...dues.filter((d) => d.at <= now && now < d.event).map((d) => ({ key: d.key, dueAt: d.at })),
            ...all.flatMap((s) => changedSoon(r, s, from)).map((key) => ({ key, dueAt: now })),
            ...open.flatMap((x) =>
              all
                .filter((s) => isAsked(x, s.id) && (isSoon(s.start, now) || isSoon(withAsks(s, x), now)))
                .map((s) => ({ key: `asked:${s.id}:${x.id}`, dueAt: now })),
            ),
          ];
          const ahead = dues.filter((d) => d.at > now).map((d) => d.at);
          const state: State = { from: now, next: ahead.length === 0 ? null : Math.min(...ahead) };
          return {
            firings: found.map((f): FoundFiring => ({
              ...f,
              labels:
                c === null
                  ? NONE
                  : { ...NONE, private: true, spaces: [w.space], privateSources: [sourceOf(c)] },
              event: { key: f.key },
            })),
            state: state as unknown as Json,
          };
        }),
      );
    },
    /** Cancelled, removed, past or moved: nobody hears of it (rule 28). */
    recheck: (r, w, keys) => ({
      keys: keys.filter((k) => said(r, w.space, w.bot, k, p.clock.now()) !== null),
    }),
  };
}

interface Word {
  title: string;
  summary: string;
  record: string;
  labels: Labels;
}
const at = (w: When): string => `${dayWords(dayOfWhen(w))} at ${hourOfWhen(w)}`;
const KIND: Readonly<Record<Segment['kind'], string>> = {
  ...{ flight: 'flight', hotel: 'stay', car: 'rented car', other: 'journey' },
};
/** What stands behind this key now, in words. Null: it does not hold any more. */
function said(r: Reader, space: string, bot: string, key: string, now: number): Word | null {
  const [what, id = '', a = '', ...rest] = key.split(':');
  const c = findCollection(r, space, TRIPS);
  const row = findRow(r, id);
  if (
    c === null ||
    !maySee(r, c, bot) ||
    row === null ||
    row.deletedAt !== null ||
    row.space !== space ||
    row.collection !== TRIPS
  )
    return null;
  const s = segmentOf(row);
  const labels = labelsOfRows(r, c, [row]);
  const word = (title: string, lines: readonly string[], of = labels): Word => ({
    ...{ title, summary: lines.join('\n'), record: id, labels: of },
  });
  if (what === 'car') {
    const side: Side = a === 'return' ? 'return' : 'pickup';
    const when = whenOf(s, side);
    if (s.kind !== 'car' || s.status === 'cancelled' || when === null) return null;
    const event = momentOf(when);
    if (event <= now || carKey(id, side, event) !== [what, id, a, ...rest].join(':')) return null;
    const place = side === 'pickup' ? s.startPlace : s.endPlace || s.startPlace;
    const asks = openAsks(r, space).filter((x) => isAsked(x, id));
    return word(
      side === 'pickup'
        ? `Your rented car: pick-up on ${at(when)}`
        : `Your rented car goes back on ${at(when)}`,
      [
        `${s.provider}${place === '' ? '' : `, ${place}`}.`,
        `${hourOfWhen(when)} on the clock there (${when.timeZone}).`,
        ...(s.reference === '' ? [] : [`Booking code: ${s.reference}.`]),
        s.hours === '' ? 'The booking does not say when the desk is open.' : `Open: ${s.hours}.`,
        ...(asks.length === 0
          ? []
          : ['A mail wants to change this booking. It waits for your yes, and nothing was changed.']),
      ],
      asks.flatMap((x) => x.asks.map((y) => y.labels)).reduce(unionLabels, labels),
    );
  }
  if (what === 'soon') {
    const x = revisionsOf(r, id).find((y) => String(y.rev) === a);
    // A later change has a word of its own, and what was taken back is none.
    if (x === undefined || !isNews(x) || row.rev !== x.rev) return null;
    const before = x.before ?? {};
    const day = startIn(before) ?? s.start;
    const on = day === null ? '' : ` on ${dayWords(dayOfWhen(day))}`;
    if (s.start !== null && momentOf(s.start) <= now) return null;
    return word(`Your ${KIND[s.kind]}${on} ${s.status === 'cancelled' ? 'was cancelled' : 'has changed'}`, [
      `${nameOf(s)}.`,
      ...changeLines(before, x.after ?? {}),
    ]);
  }
  const open = openAsks(r, space).find((x) => x.id === a);
  if (
    what !== 'asked' ||
    open === undefined ||
    !isAsked(open, id) ||
    (s.start !== null && momentOf(s.start) <= now)
  )
    return null;
  const own = open.asks.filter((x) => x.recordId === id);
  const domain = own[0]?.evidence[0]?.senderDomain;
  const on = s.start === null ? '' : ` on ${dayWords(dayOfWhen(s.start))}`;
  return word(
    `A mail wants to change your ${KIND[s.kind]}${on}`,
    [
      `${nameOf(s)}.`,
      ...own.flatMap((x) => changeLines({ [x.field]: x.before }, { [x.field]: x.after })),
      `It came from ${domain ?? 'somewhere else'} and not from where the booking came. Nothing was changed: it waits for you.`,
    ],
    own.map((x) => x.labels).reduce(unionLabels, labels),
  );
}

/** A folded firing can lose just one booking before it goes out. Read only the surviving events. */
export const remindJob: JobRunner = (i) => {
  const keys = [...new Set(i.events.flatMap((e) => (typeof e['key'] === 'string' ? [e['key']] : [])))];
  if (keys.length === 0) return Promise.resolve({ result: 'nothing' });
  return Promise.resolve<JobOutput>({
    result: 'report',
    cardAtDelivery(r, live, now) {
      const space = findAutomation(r, { bot: i.bot, slug: i.automation })?.space ?? '';
      const remaining = new Set(live.map(bareKey));
      const words = keys
        .filter((k) => remaining.has(k))
        .flatMap((key) => {
          const word = said(r, space, i.bot, key, now);
          return word === null ? [] : [{ ...word, key }];
        });
      const [first] = words;
      if (first === undefined) return null;
      const items = words.map((w, n): DigestItem => ({
        ...{
          id: `${w.record}/${n}`,
          title: w.title,
          summary: w.summary,
          source: { kind: 'tracker', ref: w.record },
        },
        ...{ asksOwner: false, actions: ['dismiss'] },
      }));
      const title = words.length === 1 ? first.title : `${words.length} things about what you have booked`;
      const range = { from: now - 1, to: now, gaps: [] };
      return {
        card: { kind: 'digest', body: { title, range, leftOut: 0, items } },
        keys: live.filter((k) => words.some((w) => w.key === bareKey(k))),
        labels: words.map((w) => w.labels).reduce(unionLabels, NONE),
      };
    },
  });
};
export const remindParts: JobParts = {
  check(params: JsonObject) {
    if (Object.keys(params).length > 0)
      throw new XinuError('invalid_argument', 'it takes no parameters', { field: 'job.params' });
  },
  describe: () => [
    {
      text: 'Tells you by code when a rented car is due, and of a change to something that begins within two days.',
    },
  ],
  anyHour: true,
};
