import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { systemClock } from '../../src/clock.ts';
import { NONE } from '../../src/tools/labels.ts';
import { samAtWork } from './fake-auth/profiles.ts';
import { type Book, FakeCalendars } from './fake-calendar/index.ts';
import {
  CAUGHT_UP,
  type FillingDaemon,
  type Row,
  fillingDaemon,
  knowsWhose,
  says,
} from './filling-daemon.ts';
import { until } from './model-lab.ts';
import type { Turn } from './scripted-provider/script.ts';

export { isAboutItem } from './filling-daemon.ts';

export const BOT = 'fundraising';
const MINUTE = 60_000;
/** So long after a meeting has ended the bot looks at it, and so often the calendars are read. */
const AFTER_MEETING = 31 * MINUTE;

/** What a model fills in about one mail or meeting. What a test leaves out is null. */
export interface Form {
  person: Json;
  firm: Json;
  next_step: Json;
  next_step_due: Json;
  stage: Json;
  stage_because: Json;
  asks_owner: Json;
}
export const EMPTY: Form = {
  ...{ person: null, firm: null, next_step: null, next_step_due: null },
  ...{ stage: null, stage_because: null, asks_owner: null },
};
/** What the model answers to a question about an item: a form, its words as they are, or a turn of its own. */
type Reads = (asked: string) => Partial<Form> | string | Turn;

export type PipelineRow = Row;
interface Event {
  title: string;
  guests: string[];
  notes?: string;
  /** Called by somebody else. */
  by?: string;
  /** The owner's own answer to that. */
  answer?: 'none' | 'accepted' | 'declined';
}
export interface PipelineDaemon extends Omit<FillingDaemon, 'rowsOf'> {
  /** The calendar beside the mail account of Work. */
  calendar: string;
  book: Book;
  calendars: FakeCalendars;
  reads: Reads;
  /** A meeting that ends in a minute, and the time until it was looked at. */
  met(e: Event): Promise<void>;
  rowsOf(slug?: string): Promise<PipelineRow[]>;
  row(contact: string): Promise<PipelineRow>;
  byHand(values: JsonObject, to?: PipelineRow): Promise<PipelineRow>;
}

/** The Fundraising bot with a mailbox and a calendar of Work. */
export async function pipelineDaemon(
  t: TestContext,
  o: {
    only?: string[];
    people?: { name: string; address: string; audience?: string }[];
    clockOff?: number;
  } = {},
): Promise<PipelineDaemon> {
  const x = { reads: (() => ({})) as Reads };
  const only = o.only ?? ['investor-mail'];
  const beside: { calendars?: FakeCalendars; calendar: string } = { calendar: '' };
  const base = await fillingDaemon(t, {
    ...{ bot: BOT, space: 'work', fills: { collection: 'pipeline', extractor: 'pipeline' }, only },
    clockOff: o.clockOff ?? 0,
    needs: ['calendar-contacts'],
    connect: (m) => m.connect('google', samAtWork, 'work', ['google_calendar']),
    reads(asked) {
      const said = x.reads(asked);
      if (typeof said === 'string') return says(said);
      return 'events' in said ? said : says(JSON.stringify({ ...EMPTY, ...said }));
    },
    world: (m) => {
      beside.calendars = new FakeCalendars(m.web, systemClock, m.auth);
    },
    async before({ d }) {
      const calendar = String(d.rows("SELECT id FROM accounts WHERE kind = 'calendar'")[0]?.['id']);
      await knowsWhose(d, calendar);
      beside.calendar = calendar;
      d.store.tx((tx) => {
        for (const [i, p] of (o.people ?? []).entries())
          tx.prepare(
            `INSERT INTO entities (id, space, kind, name, handles, audience, audience_confirmed, origin, labels, created_at)
             VALUES (?, 'work', 'person', ?, ?, ?, ?, 'owner', '{}', 0)`,
          ).run([
            ...[`ent_${String(i + 1).padStart(26, '0')}`, p.name, JSON.stringify([p.address])],
            ...[p.audience ?? null, p.audience === undefined ? 0 : 1],
          ]);
      });
      return { calendar };
    },
  });
  const { d } = base;
  const { calendar, calendars = assert.fail('no calendar') } = beside;
  const book = calendars.book(samAtWork);
  const calendarAt = (): number => base.place('calendar:calendar', 'from');
  const rowsOf = (slug = 'pipeline'): Promise<PipelineRow[]> => base.rowsOf(slug);
  return {
    ...{ ...base, calendar, book, calendars, rowsOf },
    get reads() {
      return x.reads;
    },
    set reads(fn) {
      x.reads = fn;
    },
    async met({ title, guests, notes = '', by = samAtWork.email, answer = 'accepted' }) {
      // In UTC, where no hour comes twice, and to the minute, as a calendar has it.
      const end = Math.ceil(d.host.clock.now() / MINUTE) * MINUTE + MINUTE;
      const at = (ms: number) => ({ at: new Date(ms).toISOString().slice(0, 16), zone: 'UTC' });
      book.put({
        ...{ title, notes, by, start: at(end - 30 * MINUTE), end: at(end) },
        guests: [
          ...guests.map((address) => ({ address, answer: 'accepted' as const })),
          ...(by === samAtWork.email ? [] : [{ address: samAtWork.email, answer }]),
        ],
      });
      const before = calendarAt();
      await d.waited(AFTER_MEETING);
      await until('the calendar was looked at', () => calendarAt() > before, 60_000);
      await d.waited(CAUGHT_UP);
      // The scheduler can arm its next minute check after waited has taken its timer snapshot.
      // Let that pass finish, then reach the check on the daemon clock before waiting for real I/O.
      await new Promise<void>((resolve) => setImmediate(resolve));
      await d.waited(MINUTE + 1000);
      await base.quiet();
    },
    async row(contact) {
      const all = (await rowsOf()).filter((r) => r.data['contact'] === contact);
      assert.equal(all.length, 1, `rows of ${contact}`);
      return all[0] as PipelineRow;
    },
    async byHand(values, to) {
      const which = to === undefined ? {} : { recordId: to.id, rev: to.rev };
      const op = { type: 'upsert', values, ...which };
      const at = d.host.clock.now();
      if ((await rowsOf()).length === 0) {
        // The first row makes the tracker, and the list of an app has none before.
        const { firm = null, contact = null } = values;
        const { record } = d.store.tx((tx) =>
          d.host.port('trackers').writeRecord(tx, {
            ...{ space: 'work', collection: 'pipeline', key: { firm, contact }, values, origin: 'owner' },
            ...{ labels: NONE, deviceId: d.phone.id },
            evidence: [{ kind: 'owner', ref: d.phone.id, digest: '', observedAt: at }],
          }),
        );
        return (await rowsOf()).find((r) => r.id === record.id) ?? assert.fail('it is not there');
      }
      const { id } = await d.phone.change('POST', '/trackers/work/pipeline/records', { op });
      return (await rowsOf()).find((r) => r.id === id) ?? assert.fail('it is not there');
    },
  };
}
