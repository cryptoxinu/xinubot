import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { AccountAnswer, DigestCard, DraftCard, Json, JsonObject, TripCard } from '@xinu/proto';
import { refText } from '../../src/connectors/mail/waiting.ts';
import { REMINDERS } from '../../src/trackers/reminders.ts';
import { type When, dayOfWhen, hourOfWhen } from '../../src/trackers/segments.ts';
import type { Eyes } from '../pictures/support/eyes.ts';
import { app } from './connections-journey.ts';
import { samAtWork } from './fake-auth/profiles.ts';
import type { Mail } from './fake-mail/box.ts';
import { CAUGHT_UP, type FillingDaemon, type Row, fillingDaemon, says } from './filling-daemon.ts';
import { textOf } from './loop-lab.ts';
import { type MailDaemon, knowsWhose, setUp } from './mail-daemon.ts';
import { until } from './model-lab.ts';
import type { Seen, Turn } from './scripted-provider/script.ts';

export const BOT = 'travel';
const HOUR = 60 * 60_000;

/** What a model fills in about one part of a mail. What a test leaves out is null. */
export interface Part {
  kind: 'flight' | 'hotel' | 'car' | 'other';
  provider: Json;
  reference: Json;
  service: Json;
  start_day: Json;
  start_time: Json;
  start_zone: Json;
  start_place: Json;
  end_day: Json;
  end_time: Json;
  end_zone: Json;
  end_place: Json;
  hours: Json;
  cancelled: boolean;
}
const NOTHING: Omit<Part, 'kind'> = {
  ...{ provider: null, reference: null, service: null, hours: null, cancelled: false },
  ...{ start_day: null, start_time: null, start_zone: null, start_place: null },
  ...{ end_day: null, end_time: null, end_zone: null, end_place: null },
};
export type Told = Partial<Part> & Pick<Part, 'kind'>;
/** The answer of a model that found these parts in a mail. */
export const saysParts = (parts: readonly Told[]): Turn =>
  says(JSON.stringify({ parts: parts.map((p) => ({ ...NOTHING, ...p })) }));
export type Reads = (asked: string) => Told[] | string;

/** What a company has booked, as a test says it. */
export interface Stated {
  kind: Part['kind'];
  provider: string;
  reference: string;
  service?: string;
  start: When;
  end: When;
  startPlace: string;
  endPlace?: string;
  hours?: string;
  cancelled?: boolean;
}
/** A mail about it, and what a model that reads well fills in. */
export interface Booking {
  from: string;
  subject: string;
  text: string;
  part: Told;
}
/** The three lines of a time in the form. */
const asForm = (side: 'start' | 'end', { local, timeZone }: When): Partial<Part> => ({
  ...{ [`${side}_day`]: local.slice(0, 10), [`${side}_time`]: local.slice(11), [`${side}_zone`]: timeZone },
});
/** A stay names its days and no hour. */
const written = (kind: Part['kind'], w: When): string =>
  kind === 'hotel' ? dayOfWhen(w) : `${dayOfWhen(w)} at ${hourOfWhen(w)}`;
export function booking(b: Stated, address: string): Booking {
  const {
    kind,
    provider,
    reference,
    start,
    end,
    startPlace,
    endPlace,
    service,
    hours,
    cancelled = false,
  } = b;
  const what = service === undefined ? '' : `, ${service}`;
  return {
    ...{ from: `${provider} <${address}>`, subject: `Your booking ${reference}` },
    text: [
      `${provider}: your booking ${reference}${what} ${cancelled ? 'was cancelled' : 'is confirmed'}.`,
      `It begins on ${written(kind, start)}, ${startPlace}.`,
      `It ends on ${written(kind, end)}${endPlace === undefined ? '' : `, ${endPlace}`}.`,
      ...(hours === undefined ? [] : [`The desk is open ${hours}.`]),
    ].join(' '),
    part: {
      ...{ kind, provider, reference, service: service ?? null, hours: hours ?? null, cancelled },
      ...{ ...asForm('start', start), ...asForm('end', end) },
      ...{ start_place: startPlace, end_place: endPlace ?? null },
    },
  };
}

/** The words of the message to a rental desk, whatever they are about. */
export const WROTE = 'My flight lands late. Can I still pick up the car, and how?';

export interface TripsDaemon extends Omit<FillingDaemon, 'rowsOf'> {
  /** From now on the model answers this about an item. */
  readsAs(fn: Reads): void;
  rowsOf(): Promise<Row[]>;
  ref(m: Mail): string;
  /** The cards of journeys that the owner still sees, the oldest first. */
  trips(): TripCard[];
  drafts(): DraftCard[];
  /** A mail of this booking, which the model reads as it is meant. */
  comes(b: Booking, more?: Partial<Mail>): Mail;
  /** What the reminders have told, the oldest first. */
  told(): DigestCard['items'];
  /** When the first reminder that lies ahead is due. */
  nextDue(): number;
  /** The clock goes on past a moment, until what fell due with it can begin. */
  to(moment: number): Promise<void>;
  /** Until the reminders have told so many things. */
  hasTold(n: number): Promise<void>;
  /** So many days ahead at this hour of the clock there. */
  on(days: number, hour: string, zone?: string): When;
  /** An hour ahead of a clock in this zone, to the minute, so many hours from now. */
  at(hours: number, zone?: string): When;
  /** A trip as the owner has it. The first one begins the tracker, which no route does. */
  byHand(values: JsonObject): void;
}

/** The list that a text begins with. More may follow it, as the result of a tool is one line. */
function listIn(text: string): JsonObject[] {
  for (let end = text.indexOf(']'); end !== -1; end = text.indexOf(']', end + 1))
    try {
      return JSON.parse(text.slice(0, end + 1)) as JsonObject[];
    } catch (e) {
      // A bracket within the list: it goes on.
      if (!(e instanceof SyntaxError)) throw e;
    }
  return assert.fail(`no list in ${text}`);
}
/** What the run is told to hand to the tool for drafts, when there is something. */
const toDraft = (seen: Seen): Turn | null => {
  const last = seen.blocks.at(-1);
  if (last?.type !== 'tool_result') return null;
  const said = textOf({ ...seen, head: [], blocks: seen.blocks.slice(-10) });
  const from = said.lastIndexOf('just so: ');
  if (from === -1 || said.includes('draftId')) return null;
  const all = listIn(said.slice(from + 'just so: '.length).replaceAll('\\"', '"'));
  return {
    events: [
      ...all.map((args) => ({
        tool_call: {
          name: 'tool_call',
          args: { op: 'call', name: 'draft_message', operation: 'draft', args },
        },
      })),
      { stop: 'tool_calls' as const },
    ],
  };
};

/** Sam explicitly keeps the firm's mailbox in Personal for travel. */
async function travelMail({ d, auth }: MailDaemon): Promise<{ mail: string }> {
  const owner = app(d.phone);
  const made = await d.phone.change('POST', '/accounts', {
    service: 'google',
    space: 'personal',
    parts: ['google_mail'],
  });
  const [suite] = (made as unknown as AccountAnswer).accounts;
  assert.ok(suite);
  const { id } = suite;
  await setUp(d, 'google', id);
  const { url } = await owner.open(id);
  const asked = await owner.finish(id, auth.google.consent(url, { as: samAtWork }));
  assert.deepEqual([asked.status, asked.why, asked.shown], ['pending_identity', 'space', samAtWork.email]);
  assert.ok(asked.choiceId && asked.choices?.includes('keep'));
  const done = await owner.finish(id, { choiceId: asked.choiceId, choice: 'keep' });
  assert.equal(done.status, 'connected');
  const connected = await owner.view(id);
  assert.equal(connected?.space, 'personal');
  const mail = connected?.parts?.find((p) => p.service === 'google_mail')?.id;
  assert.ok(mail);
  await knowsWhose(d, mail);
  return { mail };
}

/** The Travel bot with a mailbox of Personal. */
export async function tripsDaemon(
  t: TestContext,
  o: { only?: string[]; clockOff?: number; eyes?: Eyes } & Pick<
    Parameters<typeof fillingDaemon>[1],
    'model' | 'more' | 'lacks'
  > = {},
): Promise<TripsDaemon> {
  const known: Booking[] = [];
  const x = {
    reads: ((asked) => known.findLast((b) => asked.includes(b.text))?.part ?? []) as (
      asked: string,
    ) => ReturnType<Reads> | Told,
  };
  const only = o.only ?? ['booking-mail', REMINDERS];
  const base = await fillingDaemon(t, {
    ...{ bot: BOT, space: 'personal', fills: { collection: 'trips', extractor: 'booking' } },
    only,
    clockOff: o.clockOff ?? 0,
    connect: travelMail,
    needs: ['voices', ...(o.eyes === undefined ? [] : ['documents', 'pictures'])],
    ...(o.eyes === undefined ? {} : { eyes: o.eyes }),
    ...(o.model === undefined ? {} : { model: o.model }),
    ...(o.more === undefined ? {} : { more: o.more }),
    ...(o.lacks === undefined ? {} : { lacks: o.lacks }),
    reads(asked) {
      const said = x.reads(asked);
      return typeof said === 'string' ? says(said) : saysParts([said].flat());
    },
    also: (seen) =>
      /^BRIEF /m.test(textOf(seen)) ? says(JSON.stringify({ text: WROTE, missing: [] })) : toDraft(seen),
  });
  const { d } = base;
  const cards = (kind: string): string[] =>
    d
      .rows("SELECT body FROM cards WHERE kind = ? AND state = 'open' ORDER BY id", kind)
      .map((c) => String(c['body']));
  const nextDue = (): number => base.place(`registered:${REMINDERS}`, 'next');
  // The fake mailbox answers over a socket. Let each due poll finish before another jump expires its deadline.
  const advance = async (ms: number): Promise<void> => {
    const due = d.rows("SELECT next_at FROM watches WHERE source = 'message:mail'")[0]?.['next_at'];
    await d.waited(ms);
    if (typeof due === 'number' && due <= d.host.clock.now())
      await until('the mailbox poll to finish', () => base.place('message:mail', 'at') >= due, 60_000);
  };
  // A booking can make an overdue reminder. Let the startup catch-up window pass before
  // the first delivery, on the same clock that schedules later reminders.
  if (only.includes(REMINDERS)) await advance(CAUGHT_UP);
  // All legs count days from the same calendar date, even when New York is still a day behind.
  const today = Temporal.Instant.fromEpochMilliseconds(d.host.clock.now())
    .toZonedDateTimeISO('Europe/Lisbon')
    .toPlainDate();
  const told = (): DigestCard['items'] =>
    d
      .rows(
        `SELECT DISTINCT c.id, c.body FROM cards c JOIN deliveries v ON v.card_id = c.id
         JOIN occurrences o ON o.id = v.occurrence_id WHERE o.automation = ? ORDER BY c.id`,
        REMINDERS,
      )
      .flatMap((c) => (JSON.parse(String(c['body'])) as DigestCard).items);
  return {
    ...base,
    rowsOf: () => base.rowsOf('trips'),
    readsAs: (fn) => void (x.reads = fn),
    comes(b, more = {}) {
      known.push(b);
      return base.mail({ from: b.from, subject: b.subject, text: b.text, ...more });
    },
    told,
    nextDue,
    async to(moment) {
      await advance(Math.max(0, moment - d.host.clock.now()) + 1000);
      await until('the reminders saw the hour', () => nextDue() === 0 || nextDue() > moment);
      await advance(CAUGHT_UP);
    },
    async hasTold(n) {
      await until(`${n} things were told`, () => told().length >= n, 60_000);
      await base.quiet();
      assert.equal(told().length, n);
    },
    on(days, hour, zone = 'Europe/Lisbon') {
      return { local: `${today.add({ days }).toString()}T${hour}`, timeZone: zone };
    },
    ref: (m) => refText({ account: base.account, threadId: m.thread, messageId: m.id }),
    trips: () => cards('trip').map((c) => JSON.parse(c) as TripCard),
    drafts: () => cards('draft').map((c) => JSON.parse(c) as DraftCard),
    at(hours, zone = 'Europe/Lisbon') {
      const local = Temporal.Instant.fromEpochMilliseconds(d.host.clock.now() + hours * HOUR)
        .toZonedDateTimeISO(zone)
        .toPlainDateTime()
        .toString({ smallestUnit: 'minute' });
      return { local, timeZone: zone };
    },
    byHand(values) {
      const evidence = {
        kind: 'owner',
        ref: d.phone.id,
        digest: '',
        observedAt: d.host.clock.now(),
      } as const;
      d.store.tx((tx) =>
        d.host.port('trackers').writeRecord(tx, {
          ...{ space: 'personal', collection: 'trips', key: {}, values, origin: 'owner' },
          evidence: [evidence],
          labels: { spaces: ['personal'], private: false, untrusted: false, privateSources: [] },
          deviceId: d.phone.id,
        }),
      );
    },
  };
}
