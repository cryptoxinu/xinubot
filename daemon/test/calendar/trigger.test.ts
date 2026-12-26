import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { rowOf } from '../../src/connections/rows.ts';
import type { Account } from '../../src/connections/types.ts';
import type { CalendarEvent, Look } from '../../src/connectors/calendar/index.ts';
import { calendarSource } from '../../src/connectors/calendar/trigger.ts';
import type { Reader } from '../../src/engine/rows.ts';
import { XinuError } from '../../src/errors.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { type Watch, registerTriggerSource } from '../../src/scheduler/triggers/port.ts';
import { automation } from '../support/automations.ts';
import { calendarStart } from '../support/calendar-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { MINUTE } from '../support/scheduler-lab.ts';
import { ACCOUNTS, triggersLab, watches } from '../support/triggers-lab.ts';

const HOUR = 60 * MINUTE;
type Of = Extract<Trigger, { kind: 'calendar' }>;
const before = (offset: number): Of => ({
  ...{ kind: 'calendar', account: ACCOUNTS.calendar, before: true, offset },
});
const after = (offset: number): Of => ({
  ...{ kind: 'calendar', account: ACCOUNTS.calendar, after: true, offset },
});

/** What the calendars of one account show. It outlives the daemon. */
class Diary {
  events: CalendarEvent[] = [];
  failed: string[] = [];
  partly: string[] = [];
  looks = 0;
  /** At this look the event is called off. */
  callsOff: { look: number; event: CalendarEvent } | null = null;

  put(id: string, start: number, minutes = 30, more: Partial<CalendarEvent> = {}): CalendarEvent {
    const timed = (at: number) => ({
      ...{ kind: 'timed' as const, timeZone: 'UTC', at: new Date(at).toISOString().slice(0, 16) },
    });
    const end = start + minutes * MINUTE;
    const e: CalendarEvent = {
      ...{ id: `00000000.${id}`, seriesId: null, version: '1', title: id, startUtc: start, endUtc: end },
      ...{ start: timed(start), end: timed(end), isMine: true, attendees: [], attendeesKnown: true },
      rooms: [],
      ...{ status: 'confirmed', isFree: false, hidden: [], accountId: ACCOUNTS.calendar, calendarId: 'c1' },
      ...more,
    };
    this.events.push(e);
    return e;
  }
  move(e: CalendarEvent, start: number): void {
    e.endUtc += start - e.startUtc;
    e.startUtc = start;
  }
  zone(): string {
    return 'Europe/Berlin';
  }
  row(r: Reader, id: string): Account {
    return rowOf(r, id);
  }
  list(_: Account, r: { start: number; end: number }): Promise<Look> {
    this.looks += 1;
    if (this.callsOff?.look === this.looks) this.callsOff.event.status = 'cancelled';
    const events = this.events.filter(
      (e) => e.startUtc < r.end && (e.endUtc > r.start || e.startUtc >= r.start),
    );
    const names = new Map([
      ['c1', 'Home'],
      ['c2', 'Team'],
    ]);
    return Promise.resolve({
      events: events
        .filter((e) => !this.failed.includes(names.get(e.calendarId) ?? ''))
        .map((e) => ({ ...e })),
      ...{ failed: this.failed, partly: this.partly, names },
    });
  }
}

async function start(t: TestContext) {
  const diary = new Diary();
  const lab = await triggersLab(
    t,
    {},
    {
      wire: (h) =>
        registerTriggerSource(
          'calendar:calendar',
          calendarSource({ clock: h.clock, store: () => h.store, calendar: diary }),
        ),
    },
  );
  const from = lab.b.clock.now();
  /** Minutes since the start at which something began, by the names of the events. */
  const fired = (slug: string): string[] =>
    lab
      .all(slug)
      .filter((o) => o.state !== 'skipped')
      .map((o) => `${o.key.split(':')[2]?.slice(9) ?? ''} ${Math.round((o.dueAt - from) / MINUTE)}`);
  return { diary, lab, from, fired };
}

test('trigger.calendar: once so long before it begins, and once so long after it ends', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  diary.put('dentist', from + HOUR);
  await lab.make(watches('soon', before(10)));
  await lab.make(watches('over', after(15)));
  await lab.pass(49 * MINUTE, MINUTE);
  assert.deepEqual([fired('soon'), fired('over')], [[], []]);
  await lab.pass(2 * MINUTE, MINUTE);
  assert.deepEqual([fired('soon'), fired('over')], [['dentist 50'], []]);
  const [event] = lab.scripts.seen.at(-1)?.input.events as JsonObject[];
  assert.deepEqual([event?.['when'], event?.['minutes']], ['before', 10]);
  assert.equal((event?.['event'] as JsonObject)['title'], 'dentist');
  await lab.pass(3 * HOUR, MINUTE);
  assert.deepEqual([fired('soon'), fired('over')], [['dentist 50'], ['dentist 105']]);
});

test('trigger.calendar: a moved one has its new time only, and one called off or declined has none', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  const moved = diary.put('moved', from + HOUR);
  const gone = diary.put('gone', from + HOUR);
  const declined = diary.put('declined', from + HOUR);
  await lab.make(watches('soon', before(10)));
  await lab.pass(20 * MINUTE, MINUTE);
  diary.move(moved, from + 2 * HOUR);
  await lab.pass(29 * MINUTE, MINUTE);
  // A minute before.
  gone.status = 'cancelled';
  declined.myResponse = 'declined';
  await lab.pass(3 * HOUR, MINUTE);
  assert.deepEqual(fired('soon'), ['moved 110']);
});

test('trigger.calendar: one that is called off between its time and the work starts nothing', async (t) => {
  const { diary, lab, from } = await start(t);
  const event = diary.put('dentist', from + HOUR);
  await lab.make(watches('soon', before(10)));
  await lab.pass(49 * MINUTE, MINUTE);
  // The next look finds it, and the one right before the work does not.
  diary.callsOff = { look: diary.looks + 2, event };
  await lab.pass(5 * MINUTE, MINUTE);
  assert.equal(lab.all('soon').length, 1);
  assert.deepEqual(lab.scripts.seen, []);
});

test('trigger.calendar: what is put in late still counts, and what was near before it was switched on does not', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  diary.put('old', from + 5 * MINUTE);
  await lab.make(watches('soon', before(30)));
  await lab.pass(MINUTE);
  diary.put('new', from + 20 * MINUTE);
  await lab.pass(HOUR, MINUTE);
  assert.deepEqual(fired('soon'), ['new -10']);
});

test('trigger.calendar: a whole day begins at midnight in the zone of its calendar', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  // Midnight in Auckland, 11 hours from now.
  diary.put('holiday', from + 11 * HOUR, 24 * 60, {
    ...{ start: { kind: 'all_day', date: '2027-01-16' }, end: { kind: 'all_day', date: '2027-01-17' } },
  });
  await lab.make(watches('eve', before(60)));
  await lab.pass(12 * HOUR, 5 * MINUTE);
  assert.deepEqual(fired('eve'), ['holiday 600']);
});

test('trigger.calendar: after a time away nothing is said before a meeting that has begun, and what follows it is made up for', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  diary.put('begun', from + 2 * HOUR);
  diary.put('ahead', from + 4 * HOUR);
  await lab.make(watches('soon', before(90)));
  await lab.make(watches('over', after(15)));
  await lab.make(watches('strict', after(15), { missed: 'skip' }));
  await lab.pass(5 * MINUTE);
  await lab.b.crash(() => lab.b.clock.set(3 * HOUR));
  await lab.pass(10 * MINUTE, MINUTE);
  assert.deepEqual(fired('soon'), ['ahead 150']);
  assert.deepEqual([fired('over'), fired('strict')], [['begun 165'], []]);
});

test('trigger.calendar: a calendar that does not answer keeps no other from its time, and loses nothing', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  diary.put('home', from + HOUR);
  diary.put('team', from + HOUR, 30, { calendarId: 'c2' });
  await lab.make(watches('over', after(0)));
  await lab.pass(80 * MINUTE, MINUTE);
  diary.failed = ['Team'];
  await lab.pass(20 * MINUTE, MINUTE);
  assert.deepEqual(fired('over'), ['home 90']);
  diary.failed = [];
  await lab.pass(10 * MINUTE, MINUTE);
  assert.deepEqual(fired('over').sort(), ['home 90', 'team 90']);
});

test('trigger.calendar: once somebody else has signed in, what is near in their calendars already starts nothing', async (t) => {
  // Asked directly: an automation that names this very row waits for a new signature by then, and one that names a part of a
  // connection does not.
  const { diary, lab, from } = await start(t);
  const { clock } = lab.b;
  const source = calendarSource({
    clock,
    store: () => lab.b.f.host?.store ?? assert.fail(),
    calendar: diary,
  });
  const trigger = before(10);
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'personal', trigger },
    a: watches('soon', trigger),
  };
  const look = (state: Json | null) => source.poll(w, state, new AbortController().signal);
  const first = await look(null);
  diary.put('near', from + 5 * MINUTE);
  const told = (found: Awaited<ReturnType<typeof look>>) => found.firings.length;
  assert.equal(told(await look(first.state)), 1);
  lab.b.tx((x) => x.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([ACCOUNTS.calendar]));
  const second = await look(first.state);
  assert.equal(told(second), 0);
  diary.put('new', from + 6 * MINUTE);
  assert.equal(told(await look(second.state)), 1);
});

test('trigger.calendar: a trigger that says neither before nor after is refused', async (t) => {
  const { lab } = await start(t);
  const neither: Of = { kind: 'calendar', account: ACCOUNTS.calendar, offset: 10 };
  assert.throws(
    () => lab.propose(watches('none', neither)),
    (e: unknown) => e instanceof XinuError && e.code === 'invalid_argument',
  );
});

for (const provider of ['google', 'microsoft'] as const)
  test(`trigger.calendar, with the real connector it knows which run put an event there: ${provider}`, async (t) => {
    const x = await calendarStart(t);
    const account = await x.link(provider, sam);
    const source = calendarSource({
      ...{ clock: x.clock, store: () => x.f.host?.store ?? assert.fail('no daemon is there') },
      calendar: x.port('calendar').connector,
    });
    // An app may name the whole connection as well as the calendars in it.
    const named = provider === 'google' ? x.account(account).connection?.suite : account;
    const trigger: Of = { kind: 'calendar', account: named ?? '', before: true, offset: 10 };
    const w: Watch<Of> = {
      ...{ bot: 'primary', slug: 'soon', member: 0, space: 'work', trigger },
      a: automation({ slug: 'soon', trigger }),
    };
    const look = async (state: Json | null) => source.poll(w, state, new AbortController().signal);
    const first = await look(null);
    const run = await x.atWork();
    await x.tool(run, 'create', { title: 'Ours', start: { at: '2027-01-15T09:30' } });
    await run.end();
    x.book(sam).put({
      title: 'Theirs',
      ...{ start: { at: '2027-01-15T09:30', zone: 'Europe/Vienna' } },
    });
    await x.clock.advance(21 * MINUTE);
    const { firings } = await look(first.state);
    const by = new Map(firings.map((f) => [(f.event?.['event'] as JsonObject)['title'], f.byRun]));
    assert.deepEqual([...by].sort(), [
      ['Ours', run.ctx.run.id],
      ['Theirs', undefined],
    ]);
    assert.deepEqual(firings[0]?.labels.privateSources, [account]);
    const keys = firings.map((f) => f.key);
    x.book(sam).entries.forEach((e) => (e.gone = e.title === 'Theirs'));
    const still = await source.confirm?.(w, keys, new AbortController().signal);
    assert.equal(still?.keys.length, 1);
  });
