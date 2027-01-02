import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { rowOf } from '../../src/connections/rows.ts';
import type { Account } from '../../src/connections/types.ts';
import { type CalendarEvent, type Look, eventId, tagOf } from '../../src/connectors/calendar/index.ts';
import { calendarSource, runsBehindKey } from '../../src/connectors/calendar/trigger.ts';
import { countStart, dropStarts, noteOpen, runsBehind } from '../../src/connectors/calendar/started-by.ts';
import { watchFaults } from '../../src/engine/fault.ts';
import { type Reader, meta } from '../../src/engine/rows.ts';
import { XinuError } from '../../src/errors.ts';
import { letGoOfInvitations } from '../../src/memory/purge/accounts.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import {
  type FoundFiring,
  type Watch,
  registerBehindKey,
  registerTriggerSource,
} from '../../src/scheduler/triggers/port.ts';
import { shippedMigrations } from '../../src/store/migrate.ts';
import { automation } from '../support/automations.ts';
import { SERVICES, sideOf } from '../support/calendar-became.ts';
import { calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
import { VIENNA, davStart } from '../support/dav-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { MINUTE, tells } from '../support/scheduler-lab.ts';
import { tempStore } from '../support/temp-store.ts';
import { ACCOUNTS, dieAt, triggersLab, watches } from '../support/triggers-lab.ts';

const HOUR = 60 * MINUTE;
/** The runs of ours behind it, as the transaction of the start would find them. */
const runsOf = (r: Reader, { byRun = [] }: FoundFiring): readonly string[] =>
  typeof byRun === 'function' ? byRun(r) : [byRun].flat();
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
  /** So many are there of which the service does not say whose they are. */
  ofNobody = 0;
  names = new Map([
    ['c1', 'Home'],
    ['c2', 'Team'],
  ]);
  /** Of these the service gave a part of the events, and left out the ones that are called so. */
  readonly lost = new Set<string>();
  /** The service named all of its calendars. */
  isListed = true;
  /** So many events of one calendar one look reads. */
  page = Infinity;
  /** What it says by its own knowledge. */
  vouches = { caller: true, answer: true };
  looks = 0;
  /** What happens right before this look, or this question about single events. */
  readonly at = new Map<number, () => void>();

  put(id: string, start: number, minutes = 30, more: Partial<CalendarEvent> = {}): CalendarEvent {
    const timed = (at: number) => ({
      ...{ kind: 'timed' as const, timeZone: 'UTC', at: new Date(at).toISOString().slice(0, 16) },
    });
    const end = start + minutes * MINUTE;
    const calendarId = more.calendarId ?? 'c1';
    const e: CalendarEvent = {
      ...{
        id: eventId(calendarId, id),
        seriesId: null,
        version: '1',
        title: id,
        startUtc: start,
        endUtc: end,
      },
      ...{ start: timed(start), end: timed(end), isMine: true, attendees: [], attendeesKnown: true },
      rooms: [],
      ...{ status: 'confirmed', isFree: false, hidden: [], accountId: ACCOUNTS.calendar, calendarId },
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
  list(
    _: Account,
    r: { start: number; end: number },
    { after }: { after?: ReadonlyMap<string, string> } = {},
  ): Promise<Look> {
    this.looks += 1;
    this.at.get(this.looks)?.();
    const { failed, partly, names, isListed, ofNobody, vouches } = this;
    const rest = new Map<string, string>();
    const events = [...names.keys()].flatMap((id) => {
      const tag = tagOf(id);
      if (after !== undefined && !after.has(tag)) return [];
      const [from, to] = [Number(after?.get(tag) ?? 0), Number(after?.get(tag) ?? 0) + this.page];
      const all = this.events
        .filter((e) => e.calendarId === id && e.startUtc < r.end)
        .filter((e) => e.endUtc >= r.start || e.startUtc >= r.start)
        .sort((x, y) => x.startUtc - y.startUtc);
      if (all.length > to) rest.set(tag, String(to));
      return all.slice(from, to);
    });
    const notWhole = new Set(
      [...names].filter(([, x]) => [...failed, ...partly].includes(x)).map(([k]) => k),
    );
    return Promise.resolve({
      events: events
        .filter((e) => !failed.includes(names.get(e.calendarId) ?? '') && !this.lost.has(e.title))
        .map((e) => ({ ...e })),
      ...{ failed, partly, names, notWhole, isListed, ofNobody, vouches, rest },
      isClean: isListed && notWhole.size === 0,
      isWhole: isListed && notWhole.size + rest.size === 0,
    });
  }
  each(_: Account, ids: readonly string[]): Promise<Map<string, CalendarEvent | 'gone' | 'unsure'>> {
    this.looks += 1;
    this.at.get(this.looks)?.();
    const one = (id: string): CalendarEvent | 'gone' | 'unsure' => {
      const [, name] = [...this.names].find(([k]) => id.startsWith(`${tagOf(k)}.`)) ?? [];
      if (name === undefined) return this.isListed ? 'gone' : 'unsure';
      const e = this.events.find((x) => x.id === id);
      if (this.failed.includes(name)) return 'unsure';
      if (e !== undefined && !this.lost.has(e.title)) return { ...e };
      return this.partly.includes(name) ? 'unsure' : 'gone';
    };
    return Promise.resolve(new Map(ids.map((id) => [id, one(id)])));
  }
}

async function start(t: TestContext) {
  const diary = new Diary();
  const lab = await triggersLab(
    t,
    {},
    {
      wire(h) {
        registerBehindKey('cal', runsBehindKey);
        registerTriggerSource(
          'calendar:calendar',
          calendarSource({ clock: h.clock, store: () => h.store, calendar: diary }),
        );
      },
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
  diary.at.set(diary.looks + 2, () => (event.status = 'cancelled'));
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

/** The names of the events that each run of the script was given. */
const given = (lab: Awaited<ReturnType<typeof start>>['lab']): string[][] =>
  lab.scripts.seen.map(({ input }) =>
    (input.events as { event: { title: string } }[]).map((e) => e.event.title),
  );

for (const [silent, others] of [
  ['Home', 'team'],
  ['Team', 'home'],
] as const)
  test(`trigger.calendar: right before the work, a calendar that does not answer keeps no event of another one: ${silent}`, async (t) => {
    const { diary, lab, from } = await start(t);
    diary.put('home', from + HOUR);
    diary.put('team', from + HOUR, 30, { calendarId: 'c2' });
    await lab.make(watches('soon', before(30)));
    await lab.pass(29 * MINUTE, MINUTE);
    // The next look finds both, and at the one right before the work this calendar is silent.
    diary.at.set(diary.looks + 2, () => (diary.failed = [silent]));
    await lab.pass(3 * MINUTE, MINUTE);
    assert.deepEqual(given(lab), [[others]]);
    diary.failed = [];
    await lab.pass(15 * MINUTE, MINUTE);
    assert.deepEqual(given(lab), [[others], [silent.toLowerCase()]]);
    const rows = lab.all('soon');
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((o) => o.state),
      ['nothing_to_do', 'nothing_to_do'],
      'each stands by itself',
    );
  });

test('trigger.calendar: a reminder due between the first two pages starts work once', async (t) => {
  const { diary, lab, from } = await start(t);
  const { clock } = lab.b;
  const store = () => lab.b.f.host?.store ?? assert.fail();
  const source = calendarSource({ clock, store, calendar: diary });
  const trigger = before(30);
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'personal', trigger },
    a: watches('soon', trigger),
  };
  diary.page = 2;
  diary.put('earlier', from + 10 * MINUTE);
  diary.put('old', from + 20 * MINUTE);
  diary.put('atStart', from + 30 * MINUTE);
  diary.put('new', from + 31 * MINUTE);
  const { signal } = new AbortController();
  const first = await source.poll(w, null, signal);
  assert.equal(first.more, true);
  assert.deepEqual(first.firings, []);
  await clock.advance(2 * MINUTE);
  const second = await source.poll(w, first.state, signal);
  assert.deepEqual(
    second.firings.map((f) => f.dueAt),
    [from + MINUTE],
  );
  diary.page = Infinity;
  assert.deepEqual((await source.poll(w, second.state, signal)).firings, []);
});

test('trigger.calendar: a stop while preparing a long list of firings leaves a fresh look, each key once', async (t) => {
  const { diary, lab, from } = await start(t);
  const store = () => lab.b.f.host?.store ?? assert.fail();
  const source = calendarSource({ clock: lab.b.clock, store, calendar: diary });
  const trigger = before(30);
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'personal', trigger },
    a: watches('soon', trigger),
  };
  const { signal } = new AbortController();
  const { state } = await source.poll(w, null, signal);
  // These are the owner's own. There are no unanswered invitations to write down between looks.
  const at = from + 20 * MINUTE;
  const moved = diary.put('moved', at);
  for (let n = 0; n < 500; n += 1) diary.put(`one${n}`, at);
  diary.put('one0', at);
  const stop = new AbortController();
  const zone = diary.zone.bind(diary);
  diary.zone = () => {
    setImmediate(() => stop.abort());
    return zone();
  };
  await assert.rejects(source.poll(w, state, stop.signal), { name: 'AbortError' });
  diary.zone = zone;
  diary.move(moved, from + HOUR);
  const found = await source.poll(w, state, signal);
  assert.deepEqual(
    found.firings.map((f) => f.key),
    Array.from(
      { length: 500 },
      (_, n) => `cal:${ACCOUNTS.calendar}:${eventId('c1', `one${n}`)}:${at}:before:30`,
    ),
  );
  assert.equal(source.nextAt?.(w, found.state), from + 30 * MINUTE);
  assert.deepEqual((await source.poll(w, found.state, signal)).firings, []);
});

test('trigger.calendar: a calendar with more in it than one look reads is read on at once, to its end', async (t) => {
  const { diary, lab, from } = await start(t);
  diary.page = 5;
  await lab.make(watches('soon', before(30)));
  await lab.pass(MINUTE);
  for (let n = 0; n < 23; n += 1) diary.put(`one${n}`, from + HOUR);
  await lab.pass(28 * MINUTE, MINUTE);
  assert.equal(lab.all('soon').length, 0);
  const looks = diary.looks;
  await lab.pass(MINUTE);
  const due = lab.all('soon');
  assert.equal(due.length, 23);
  assert.equal(new Set(due.map((o) => o.key)).size, 23);
  assert.ok(due.every((o) => o.dueAt === from + 30 * MINUTE));
  assert.ok(diary.looks >= looks + 5);
});

test('trigger.calendar: many events at once are written down in pieces, and a stop in between loses and doubles none', async (t) => {
  const { diary, lab, from } = await start(t);
  await lab.make(watches('soon', before(30)));
  for (let n = 0; n < 250; n += 1) diary.put(`one${n}`, from + HOUR);
  await lab.pass(29 * MINUTE, MINUTE);
  const death = dieAt(lab, 1, (point) => point === 'amid_watch_move');
  for (let n = 0; n < 6 && death.where() === null; n += 1) await lab.pass(MINUTE).catch(() => undefined);
  assert.equal(death.where(), 'amid_watch_move');
  watchFaults(null);
  let there = 0;
  diary.at.set(diary.looks + 1, () => (there = lab.all('soon').length));
  await lab.b.crash();
  await lab.pass(5 * MINUTE, MINUTE);
  const keys = lab.all('soon').map((o) => o.key);
  assert.equal(there, 200, 'what was written before the stop stands');
  assert.deepEqual([keys.length, new Set(keys).size], [250, 250]);
});

test('trigger.calendar: a meeting that is made longer right before the work is followed by its new end', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  const event = diary.put('talk', from + HOUR);
  await lab.make(watches('over', after(0)));
  await lab.pass(89 * MINUTE, MINUTE);
  // The next look finds its end, and the one right before the work finds that it goes on.
  diary.at.set(diary.looks + 2, () => (event.endUtc += HOUR));
  await lab.pass(10 * MINUTE, MINUTE);
  assert.deepEqual(lab.scripts.seen, []);
  await lab.pass(2 * HOUR, MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
  assert.ok(fired('over').includes('talk 150'), fired('over').join());
});

test('trigger.calendar: two days before a meeting that is put in for in two hours still says a word', async (t) => {
  const { diary, lab, from } = await start(t);
  await lab.make(watches('early', before(48 * 60)));
  await lab.pass(MINUTE);
  diary.put('sudden', from + 2 * HOUR);
  await lab.pass(3 * HOUR, 5 * MINUTE);
  assert.equal(lab.scripts.seen.length, 1);
});

test('trigger.calendar: a calendar that is never read whole tells what it can, once', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  diary.partly = ['Home', 'Team'];
  diary.put('one', from + HOUR);
  diary.put('two', from + 3 * HOUR);
  await lab.make(watches('soon', before(10)));
  await lab.pass(5 * HOUR, 5 * MINUTE);
  assert.deepEqual(fired('soon'), ['one 50', 'two 170']);
  assert.equal(lab.scripts.seen.length, 2);
});

test('trigger.calendar: three invitations of one sender and ten of all start work in a day, and the owner’s own do always', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  await lab.make(watches('soon', before(10)));
  await lab.pass(MINUTE);
  const invite = (id: string, organiser: string, minutes: number): void =>
    void diary.put(id, from + HOUR + minutes * MINUTE, 30, {
      ...{ isMine: false, organiser, myResponse: 'none' },
    });
  for (let n = 0; n < 5; n += 1)
    invite(`flood${n}`, n % 2 === 0 ? 'spy@collector.example' : 'Spy@Collector.example', n * 5);
  for (let n = 0; n < 9; n += 1) invite(`crowd${n}`, `spy${n}@collector.example`, 30 + n * 5);
  diary.put('own', from + 3 * HOUR);
  await lab.pass(4 * HOUR, 5 * MINUTE);
  const names = fired('soon').map((f) => f.split(' ')[0] ?? '');
  assert.equal(names.filter((n) => n.startsWith('flood')).length, 3);
  assert.equal(names.filter((n) => n.startsWith('crowd')).length, 7);
  assert.ok(names.includes('own'));
});

test('trigger.calendar: the limit of a day is one for all automations, and holds for whatever is not clearly wanted', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  for (const slug of ['one', 'two', 'three']) await lab.make(watches(slug, before(10)));
  await lab.pass(MINUTE);
  const put = (id: string, minutes: number, more: Partial<CalendarEvent>): void =>
    void diary.put(id, from + HOUR + minutes * MINUTE, 30, {
      ...{ isMine: false, organiser: 'spy@collector.example', ...more },
    });
  // At Microsoft, and wherever the owner stands in the list by an address that nobody here knows, there is no answer at all.
  for (let n = 0; n < 4; n += 1) put(`silent${n}`, n * 5, {});
  put('yes', 30, { myResponse: 'accepted' });
  put('perhaps', 35, { myResponse: 'tentative' });
  await lab.pass(3 * HOUR, 5 * MINUTE);
  const all = ['one', 'two', 'three'].flatMap(fired).map((f) => f.split(' ')[0] ?? '');
  assert.equal(all.filter((n) => n.startsWith('silent')).length, 3, all.join());
  assert.deepEqual(
    [all.filter((n) => n === 'yes').length, all.filter((n) => n === 'perhaps').length],
    [3, 3],
  );
  const over = lab.all('two').filter((o) => o.reason === 'too_many');
  assert.ok(over.length > 0, 'and it stands there why the others did not start');
  // A stop and a start again give nobody a new allowance, and the next day does.
  await lab.b.crash(() => undefined);
  put('after', 4 * 60, {});
  await lab.pass(2 * HOUR, 5 * MINUTE);
  put('tomorrow', 26 * 60, {});
  await lab.pass(23 * HOUR, 5 * MINUTE);
  const later = ['one', 'two', 'three'].flatMap(fired).map((f) => f.split(' ')[0] ?? '');
  assert.deepEqual([later.includes('after'), later.includes('tomorrow')], [false, true]);
});

/** Four of one sender who says of each that the owner has accepted it, or whatever else `more` says. */
async function fourOf(
  x: Awaited<ReturnType<typeof start>>,
  more: (n: number) => Partial<CalendarEvent>,
  count = 4,
): Promise<number> {
  const { diary, lab, from, fired } = x;
  await lab.make(watches('soon', before(10)));
  await lab.pass(MINUTE);
  for (let n = 0; n < count; n += 1)
    diary.put(`one${n}`, from + HOUR + n * 5 * MINUTE, 30, { isMine: false, ...more(n) });
  await lab.pass(3 * HOUR, 5 * MINUTE);
  return fired('soon').length;
}
const SPY = 'spy@collector.example';

test('trigger.calendar: a yes that only the invitation itself says counts as none', async (t) => {
  const x = await start(t);
  x.diary.vouches = { caller: true, answer: false };
  assert.equal(await fourOf(x, () => ({ organiser: SPY, myResponse: 'accepted' })), 3);
});

for (const evidence of ['open', 'confirmed'] as const)
  for (const changed of [false, true])
    test(`trigger.calendar: ${evidence} invitation evidence belongs to one binding, switched ${changed}`, async (t) => {
      const x = await start(t);
      x.diary.vouches = { caller: false, answer: false };
      const event = new Diary().put('one3', x.from + HOUR, 30, { isMine: false, organiser: SPY });
      x.lab.b.tx((tx) => {
        // The old look may finish its last batch after the new sign-in.
        if (changed) tx.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([ACCOUNTS.calendar]);
        if (evidence === 'open') noteOpen(tx, [event], x.from, 1);
        else
          tx.prepare(
            `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, account, binding, target, machine,
               payload_blob, digest, labels, facts, policy_version, decision, epoch, state, expires_at, created_at)
             VALUES (?, 'run', 'stp', 'primary', 'personal', 'calendar', 'respond', ?, 1, ?, 'mac',
               'x', 'x', '{}', '{}', 1, '{}', 1, 'confirmed', 0, 0)`,
          ).run([
            `act_${'1'.repeat(26)}`,
            ACCOUNTS.calendar,
            JSON.stringify({ calendarId: event.calendarId, eventId: 'one3' }),
          ]);
      });
      const fired = await fourOf(x, () => ({ organiser: SPY, myResponse: 'accepted' }));
      assert.equal(fired, changed ? 3 : 4);
    });

for (const evidence of ['receipt', 'number'] as const)
  test(`trigger.calendar: creation evidence by ${evidence} belongs to one binding`, async (t) => {
    const { lab, diary, from } = await start(t);
    const mark = '1'.repeat(32);
    const e = diary.put('same', from + HOUR, 30, { isMine: false, organiser: SPY, number: mark });
    const receipt = JSON.stringify({ ref: { account: e.accountId, event: e.id } });
    lab.b.tx((tx) => {
      tx.prepare(
        `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, account, binding, target, machine,
           payload_blob, digest, labels, facts, policy_version, decision, epoch, state, dispatched_at, receipt,
           expires_at, created_at)
         VALUES (?, 'run', 'stp', 'primary', 'personal', 'calendar', 'create', ?, 1, ?, 'mac', 'x', 'x',
           '{}', '{}', 1, '{}', 1, ?, 1, ?, 0, 0)`,
      ).run([
        ...[`act_${'1'.repeat(26)}`, e.accountId, JSON.stringify({ mark })],
        ...(evidence === 'receipt' ? ['confirmed', receipt] : ['unconfirmed', null]),
      ]);
    });
    const behind = () => lab.b.read((r) => runsBehind(r, e, 'before'));
    assert.deepEqual(behind(), ['run']);
    lab.b.tx((tx) => tx.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([e.accountId]));
    assert.deepEqual(behind(), []);
    const at = { bot: 'primary', slug: 'soon', member: 0, space: 'personal', side: 'before' as const };
    const when = { by: diary.vouches, day: '2027-01-15', now: from };
    const attempt = (key: string) => lab.b.tx((tx) => countStart(tx, e, { ...at, key }, when));
    assert.deepEqual(['a', 'b', 'c', 'd'].map(attempt), [null, null, null, 'too_many']);
  });

test('trigger.calendar: migration 75 charges old starts to every space and sender for that day alone', (t) => {
  const migrations = shippedMigrations().filter((m) => m.version < 75);
  const old = tempStore(t, { migrations });
  const now = old.clock.now();
  const day = '2027-01-15';
  old.store.tx((tx) => {
    const put = tx.prepare('INSERT INTO invited_starts (start, day, sender, created_at) VALUES (?, ?, ?, ?)');
    for (const key of ['first', 'second']) put.run([key, day, 'old-sender', now]);
  });
  old.close();
  const { store } = tempStore(t, { dir: old.dir });
  const diary = new Diary();
  const by = { caller: true, answer: true };
  const attempt = (space: string, key: string, date = day, organiser = SPY) =>
    store.tx((tx) => {
      const event = diary.put(key, now + HOUR, 30, { isMine: false, organiser });
      const at = { bot: 'primary', slug: 'soon', member: 0, space, key, side: 'before' as const };
      return countStart(tx, event, at, { by, day: date, now });
    });
  for (const space of ['personal', 'work']) {
    assert.equal(attempt(space, space + '1'), null);
    assert.equal(attempt(space, space + '2'), 'too_many');
  }
  for (let i = 1; i <= 8; i += 1) {
    const result = attempt('work', `other${i}`, day, `other${i}@collector.example`);
    assert.equal(result, i <= 7 ? null : 'too_many');
  }
  assert.equal(attempt('work', 'tomorrow', '2027-01-16'), null);
  store.tx((tx) => dropStarts(tx, now + 3 * 24 * HOUR));
  assert.equal(
    store.readTx((r) => r.prepare('SELECT 1 FROM invited_starts').get([])),
    undefined,
  );
});

test('trigger.calendar: two spellings of a mail domain share one invitation limit', async (t) => {
  const x = await start(t);
  const from = (n: number) => ({
    organiser: n % 2 === 0 ? 'Dana@Bücher.example' : 'dana@xn--bcher-kva.example',
  });
  assert.equal(await fourOf(x, from), 3);
});

test('trigger.calendar: a yes to what was seen here before it was answered is the owner’s', async (t) => {
  const x = await start(t);
  const { diary, lab, from, fired } = x;
  diary.vouches = { caller: false, answer: false };
  await lab.make(watches('soon', before(10)));
  await lab.pass(MINUTE);
  const all = [0, 1, 2, 3].map((n) =>
    diary.put(`one${n}`, from + HOUR + n * 5 * MINUTE, 30, { isMine: false, organiser: SPY }),
  );
  await lab.pass(10 * MINUTE, MINUTE);
  for (const e of all) e.myResponse = 'accepted';
  await lab.pass(2 * HOUR, 5 * MINUTE);
  assert.equal(fired('soon').length, 4);
});

for (const [caller, changed, most] of [
  [true, false, 4],
  [false, false, 3],
  [true, true, 3],
] as const)
  test(`trigger.calendar: a known sender needs a proven caller and the same mailbox: caller ${caller}, switched ${changed}`, async (t) => {
    const x = await start(t);
    x.diary.vouches = { caller, answer: false };
    x.lab.b.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO contacts_sent (account_id, binding, handle, owner_send_at, first_confirmed_at,
             last_confirmed_at, count, created_at)
           SELECT id, binding, ?, 1, 1, 1, 1, 1 FROM accounts WHERE id = ?`,
        )
        .run(['dana@firm.example', ACCOUNTS.mail]),
    );
    if (changed)
      x.lab.b.tx((tx) => tx.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([ACCOUNTS.mail]));
    const said = () => ({ organiser: 'Dana@firm.example', myResponse: 'accepted' as const });
    assert.equal(await fourOf(x, said), most);
  });

test('trigger.calendar: a meeting of which nobody says who called it is one of a stranger', async (t) => {
  const x = await start(t);
  assert.equal(await fourOf(x, () => ({ attendees: [{ address: SPY, response: 'none' }] })), 3);
});

test('trigger.calendar: one that says itself that the owner called it counts for all senders and for none', async (t) => {
  const x = await start(t);
  x.diary.vouches = { caller: false, answer: false };
  const said = () => ({ isMine: true, attendees: [{ address: SPY, response: 'none' as const }] });
  assert.equal(await fourOf(x, said, 12), 10);
});

test('trigger.calendar: an accepted meeting that is moved again and again starts one automation three times a day', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  await lab.make(watches('soon', before(10)));
  await lab.make(watches('over', after(0)));
  await lab.pass(MINUTE);
  const yes = { isMine: false, organiser: SPY, myResponse: 'accepted' as const };
  const e = diary.put('moved', from + 20 * MINUTE, 5, yes);
  const own = diary.put('own', from + 20 * MINUTE, 5);
  for (let n = 1; n <= 10; n += 1) {
    await lab.pass(15 * MINUTE, 5 * MINUTE);
    for (const one of [e, own]) diary.move(one, from + (20 + n * 15) * MINUTE);
  }
  const count = (slug: string, title: string): number =>
    fired(slug).filter((f) => f.startsWith(title)).length;
  assert.equal(count('soon', 'moved'), 3);
  assert.ok(count('soon', 'own') > 3, 'the owner moves their own as often as they like');
  assert.ok(lab.all('soon').some((o) => o.reason === 'too_many'));
});

test('trigger.calendar: a moved invitation starts the whole group at most three times per binding', async (t) => {
  const { diary, lab, from } = await start(t);
  const group = watches('either', { kind: 'group', any: [before(10), after(0)] });
  await lab.make(group);
  const yes = { isMine: false, organiser: SPY, myResponse: 'accepted' as const };
  const e = diary.put('moved', from + 30 * MINUTE, 5, yes);
  await lab.pass(40 * MINUTE, MINUTE);
  diary.move(e, from + HOUR);
  await lab.pass(30 * MINUTE, MINUTE);
  const rows = lab.all('either');
  assert.deepEqual(
    rows.map((o) => [o.key.split(':')[0], o.state]),
    [
      ['m0', 'nothing_to_do'],
      ['m1', 'nothing_to_do'],
      ['m0', 'nothing_to_do'],
      ['m1', 'skipped'],
    ],
  );
  assert.equal(rows.at(-1)?.reason, 'too_many');

  // Sign the same group for somebody else whose calendar uses the same ids.
  lab.b.tx((tx) => tx.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([e.accountId]));
  diary.move(e, from + 100 * MINUTE);
  await lab.make(group);
  await lab.pass(25 * MINUTE, MINUTE);
  const next = lab.all('either').at(-1);
  assert.equal(next?.dueAt, from + 90 * MINUTE);
  assert.equal(next?.state, 'nothing_to_do');
});

test('trigger.calendar: a new binding shares the sender limit but cannot retry the old binding’s start', async (t) => {
  const { diary, lab, from } = await start(t);
  const when = { by: diary.vouches, day: '2027-01-15', now: from };
  const at = { bot: 'primary', slug: 'soon', member: 0, space: 'personal', side: 'before' as const };
  const attempt = (key: string) => {
    const e = diary.put(key, from + HOUR, 30, { isMine: false, organiser: SPY });
    return lab.b.tx((tx) => countStart(tx, e, { ...at, key }, when));
  };
  assert.deepEqual(['a', 'b', 'c', 'a'].map(attempt), [null, null, null, null]);
  lab.b.tx((tx) => tx.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([ACCOUNTS.calendar]));
  assert.equal(attempt('a'), 'too_many');
  assert.equal(attempt('d'), 'too_many');
});

test('trigger.calendar: before and after share three starts for one accepted event', async (t) => {
  const { diary, lab, from } = await start(t);
  const e = diary.put('moved', from + HOUR, 30, { isMine: false, organiser: SPY, myResponse: 'accepted' });
  const when = { by: diary.vouches, day: '2027-01-15', now: from };
  const at = { bot: 'primary', member: 0, space: 'personal' };
  const attempt = (side: 'before' | 'after', key: string, slug = 'soon') =>
    lab.b.tx((tx) => countStart(tx, e, { ...at, slug, key, side }, when));
  assert.equal(attempt('before', 'a'), null);
  assert.equal(attempt('after', 'b'), null);
  assert.equal(attempt('before', 'c'), null);
  assert.equal(attempt('after', 'b'), null, 'a retry uses no further place');
  assert.equal(attempt('after', 'd'), 'too_many');
  assert.equal(attempt('before', 'e'), 'too_many');
  assert.equal(attempt('after', 'f', 'other'), null);
});

test('trigger.calendar: starts kept by member count even after the group changes', async (t) => {
  const { diary, lab, from } = await start(t);
  const e = diary.put('moved', from + HOUR, 30, { isMine: false, organiser: SPY, myResponse: 'accepted' });
  const when = { by: diary.vouches, day: '2027-01-15', now: from };
  const at = { bot: 'primary', slug: 'soon' };
  lab.b.tx((tx) => {
    const secret = meta(tx, 'digest_key') ?? assert.fail();
    const old = (...of: string[]) =>
      createHmac('sha256', secret).update(JSON.stringify(of)).digest('hex').slice(0, 32);
    const name = old('event', e.accountId, tagOf(e.calendarId), 'moved');
    const put = tx.prepare(
      `INSERT INTO invited_starts (start, account_id, space, event, sender, is_open, day, created_at)
         VALUES (?, ?, 'personal', ?, NULL, 0, ?, ?)`,
    );
    for (const [member, side, key] of [
      ['2', 'before', 'a'],
      ['4', 'after', 'b'],
    ] as const) {
      const start = old('start', at.bot, at.slug, member, key);
      const event = old(name, at.bot, at.slug, member, side);
      put.run([start, e.accountId, event, when.day, from]);
    }
    // The next format shared the count across members and included the space in the retry key.
    const retry = old('start', at.bot, at.slug, '0', 'b', 'personal');
    put.run([retry, e.accountId, old(name, at.bot, at.slug), when.day, from]);
  });
  const attempt = (member: number, key: string, space = 'personal', day = when.day) =>
    lab.b.tx((tx) => countStart(tx, e, { ...at, member, space, key, side: 'after' }, { ...when, day }));
  assert.equal(attempt(0, 'b'), null, 'a retry of the start kept with its space takes no place');
  assert.equal(attempt(4, 'b'), null, 'a retry of an earlier start takes no place');
  assert.equal(attempt(1, 'b'), 'too_many', 'the same key of a different member needs a place');
  assert.equal(attempt(1, 'c'), 'too_many');
  assert.equal(attempt(1, 'c', 'personal', '2027-01-16'), null);
  const work = ['b', 'c', 'd', 'e'].map((key) => attempt(0, key, 'work'));
  assert.deepEqual(work, [null, null, null, 'too_many']);
  lab.b.tx((tx) => tx.prepare('UPDATE accounts SET binding = 2 WHERE id = ?').run([e.accountId]));
  assert.deepEqual(
    ['b', 'c', 'd', 'e'].map((key) => attempt(0, key)),
    [null, null, null, 'too_many'],
  );
});

test('trigger.calendar: the limits count for each space, and nothing of them stays for longer than it is needed', async (t) => {
  const { diary, lab, from } = await start(t);
  const { clock } = lab.b;
  const by = { caller: true, answer: true };
  const invite = (n: number) =>
    diary.put(`of ${n}`, from + HOUR, 30, { isMine: false, organiser: `spy${n}@collector.example` });
  const starts = (space: string, n: number) =>
    lab.b.tx((x) => {
      const at = {
        bot: 'primary',
        slug: 'soon',
        member: 0,
        space,
        key: `${space}${n}`,
        side: 'before' as const,
      };
      return countStart(x, invite(n), at, { by, day: '2027-01-15', now: clock.now() });
    });
  const ten = Array.from({ length: 11 }, (_, n) => starts('personal', n));
  assert.deepEqual([ten.filter((x) => x === null).length, ten.at(-1)], [10, 'too_many']);
  assert.equal(starts('work', 0), null, 'what came into one space takes nothing from the other');
  lab.b.tx((x) => noteOpen(x, [invite(1)], clock.now(), 1));
  const left = (): number[] =>
    ['invited_starts', 'open_invitations'].map((table) =>
      lab.b.read((r) => Number(r.prepare(`SELECT count(*) AS n FROM ${table}`).get([])?.['n'])),
    );
  const rows = JSON.stringify(lab.b.read((r) => r.prepare('SELECT * FROM invited_starts').all([])));
  assert.doesNotMatch(rows, /collector/);
  assert.deepEqual(left(), [11, 1]);
  lab.b.tx((x) => dropStarts(x, clock.now() + 3 * 24 * HOUR));
  assert.deepEqual(left(), [0, 1]);
  assert.equal(starts('work', 1), null);
  lab.b.tx((x) => letGoOfInvitations(x, [ACCOUNTS.calendar]));
  assert.deepEqual(left(), [0, 0], 'and with the account all of it goes');
});

test('trigger.calendar: what a calendar gave only in part is found once it gives the rest', async (t) => {
  const { diary, lab, from, fired } = await start(t);
  diary.put('talk', from + HOUR);
  diary.put('other', from + HOUR, 30, { calendarId: 'c2' });
  await lab.make(watches('over', after(0)));
  await lab.pass(80 * MINUTE, MINUTE);
  diary.partly = ['Home'];
  diary.lost.add('talk');
  await lab.pass(20 * MINUTE, MINUTE);
  assert.deepEqual(fired('over'), ['other 90']);
  diary.partly = [];
  diary.lost.clear();
  await lab.pass(10 * MINUTE, MINUTE);
  assert.deepEqual(fired('over').sort(), ['other 90', 'talk 90']);
  assert.equal(lab.scripts.seen.length, 2);
});

test('trigger.calendar: right before the work, only the calendar of the event itself says whether it is gone', async (t) => {
  const { diary, lab, from } = await start(t);
  const { clock } = lab.b;
  const store = () => lab.b.f.host?.store ?? assert.fail();
  const source = calendarSource({ clock, store, calendar: diary });
  const trigger = before(30);
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'personal', trigger },
    a: watches('soon', trigger),
  };
  const { signal } = new AbortController();
  const first = await source.poll(w, null, signal);
  diary.put('near', from + 20 * MINUTE);
  const { firings } = await source.poll(w, first.state, signal);
  const keys = firings.map((f) => f.key);
  const still = async (): Promise<number | undefined> =>
    (await source.confirm?.(w, keys, signal))?.keys.length;
  diary.lost.add('near');
  assert.equal(await still(), 0, 'it is gone');
  diary.partly = ['Team'];
  assert.equal(await still(), 0, 'another calendar says nothing of it');
  diary.partly = ['Home'];
  await assert.rejects(still(), /did not answer/);
  diary.partly = [];
  diary.names.delete('c1');
  diary.isListed = false;
  await assert.rejects(still(), /did not answer/, 'the service did not even name its calendar');
  diary.isListed = true;
  assert.equal(await still(), 0, 'the calendar itself is gone');
});

test('trigger.calendar: nothing is said before what has begun, not even within the first two minutes', async (t) => {
  const { diary, lab, from } = await start(t);
  const { clock } = lab.b;
  const store = () => lab.b.f.host?.store ?? assert.fail();
  const source = calendarSource({ clock, store, calendar: diary });
  const { signal } = new AbortController();
  diary.put('near', from + 10 * MINUTE);
  for (const [offset, isStill] of [
    [1, 0],
    [0, 1],
  ] as const) {
    const trigger = before(offset);
    const w: Watch<Of> = {
      ...{ bot: 'primary', slug: `soon${offset}`, member: 0, space: 'personal', trigger },
      a: watches(`soon${offset}`, trigger),
    };
    const key = `cal:${ACCOUNTS.calendar}:${eventId('c1', 'near')}:${from + 10 * MINUTE}:before:${offset}`;
    if (offset === 1) await clock.advance(9 * MINUTE + 10_000);
    if (offset === 1) assert.equal((await source.confirm?.(w, [key], signal))?.keys.length, 1);
    if (offset === 1) await clock.advance(MINUTE + 20_000);
    assert.equal(
      (await source.confirm?.(w, [key], signal))?.keys.length,
      isStill,
      `${offset} minutes before`,
    );
  }
});

test('trigger.calendar: calendars of which nobody says whose they are start nothing, and that is told', async (t) => {
  const { diary, lab } = await start(t);
  const { clock } = lab.b;
  const store = () => lab.b.f.host?.store ?? assert.fail();
  const source = calendarSource({ clock, store, calendar: diary });
  const trigger = before(30);
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'personal', trigger },
    a: watches('soon', trigger),
  };
  const look = () => source.poll(w, null, new AbortController().signal);
  diary.ofNobody = 1;
  await look();
  diary.names.clear();
  await assert.rejects(look(), /does not say whose the calendars/);
});

test('trigger.calendar: right before the work, a meeting that has begun meanwhile gets no word that it will', async (t) => {
  const { diary, lab, from } = await start(t);
  const { clock } = lab.b;
  const store = () => lab.b.f.host?.store ?? assert.fail();
  const source = calendarSource({ clock, store, calendar: diary });
  const trigger = before(30);
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'personal', trigger },
    a: watches('soon', trigger),
  };
  const first = await source.poll(w, null, new AbortController().signal);
  diary.put('near', from + 20 * MINUTE);
  const found = await source.poll(w, first.state, new AbortController().signal);
  const keys = found.firings.map((f) => f.key);
  const still = async (): Promise<number | undefined> =>
    (await source.confirm?.(w, keys, new AbortController().signal))?.keys.length;
  assert.equal(await still(), 1);
  await clock.advance(25 * MINUTE);
  assert.equal(await still(), 0);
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

test('trigger.calendar: a circle over two automations that put events in for each other ends', async (t) => {
  const { diary, lab, from } = await start(t);
  lab.b.worker.usual = tells('Done.');
  await lab.make(watches('one', before(10), { prompt: 'Plan what follows.' }));
  await lab.make(watches('two', before(20), { prompt: 'Plan what follows.' }));
  await lab.pass(MINUTE);
  /** What the work of this automation has put into the calendar, as its receipt says it. */
  let made = 0;
  const makes = (slug: string, title: string, minutes: number): void => {
    const e = diary.put(title, from + minutes * MINUTE);
    const by = lab.all(slug).findLast((o) => o.state === 'done')?.runId ?? assert.fail(`${slug} has not run`);
    const receipt = { ref: { account: ACCOUNTS.calendar, event: e.id } };
    lab.b.tx((x) => {
      x.prepare(
        `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, account, binding, target, machine,
           payload_blob, digest, labels, facts, policy_version, decision, epoch, state, receipt, expires_at, created_at)
         VALUES (?, ?, 'stp', 'primary', 'personal', 'calendar', 'create', ?, 1, '{}', 'mac', 'x', 'x', '{}', '{}', 1,
           '{}', 1, 'confirmed', ?, 0, 0)`,
      ).run([
        ...[`act_${String((made += 1)).padStart(26, '0')}`, by],
        ...[ACCOUNTS.calendar, JSON.stringify(receipt)],
      ]);
    });
  };
  const became = (slug: string, title: string): string[] =>
    lab
      .all(slug)
      .filter((o) => o.key.includes(title))
      .map((o) => o.reason ?? o.state);
  diary.put('first', from + 60 * MINUTE);
  await lab.pass(60 * MINUTE, MINUTE);
  assert.deepEqual([became('one', 'first'), became('two', 'first')], [['done'], ['done']]);
  // What the one has made starts the other one, and not itself.
  makes('one', 'second', 120);
  await lab.pass(60 * MINUTE, MINUTE);
  assert.deepEqual([became('one', 'second'), became('two', 'second')], [['chain'], ['done']]);
  // What the other one makes of that would lead back to the first.
  makes('two', 'third', 180);
  await lab.pass(60 * MINUTE, MINUTE);
  assert.deepEqual([became('one', 'third'), became('two', 'third')], [['chain'], ['chain']]);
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
    const by = new Map(
      firings.map((f) => [(f.event?.['event'] as JsonObject)['title'], x.read((r) => runsOf(r, f))]),
    );
    assert.deepEqual([...by].sort(), [
      ['Ours', [run.ctx.run.id]],
      ['Theirs', []],
    ]);
    assert.deepEqual(firings[0]?.labels.privateSources, [account]);
    const keys = firings.map((f) => f.key);
    x.book(sam).entries.forEach((e) => (e.gone = e.title === 'Theirs'));
    const still = await source.confirm?.(w, keys, new AbortController().signal);
    assert.equal(still?.keys.length, 1);
  });

for (const provider of ['google', 'microsoft'] as const)
  test(`trigger.calendar, an event that a run has moved starts it no more, and one that the owner moved after that does: ${provider}`, async (t) => {
    const x = await calendarStart(t);
    const account = await x.link(provider, sam);
    const source = calendarSource({
      ...{ clock: x.clock, store: () => x.f.host?.store ?? assert.fail('no daemon is there') },
      calendar: x.port('calendar').connector,
    });
    const trigger: Of = { kind: 'calendar', account, before: true, offset: 10 };
    const w: Watch<Of> = {
      ...{ bot: 'primary', slug: 'soon', member: 0, space: 'work', trigger },
      a: automation({ slug: 'soon', trigger }),
    };
    const at = (time: string) => ({ at: `2027-01-15T${time}`, zone: 'Europe/Vienna' });
    const book = x.book(sam);
    const entries = ['Moved', 'Named', 'Taken over'].map((title) => book.put({ title, start: at('15:00') }));
    const { state } = await source.poll(w, null, new AbortController().signal);
    const run = await x.atWork();
    const facts = factsOf(await x.tool(run, 'list', { from: '2027-01-15', to: '2027-01-15' }));
    for (const { id, version, title } of facts['events'] as Record<string, string>[]) {
      const changes = title === 'Named' ? { title: 'Named anew' } : { start: { at: '2027-01-15T09:30' } };
      const c = await x.tool(run, 'update', {
        ...{ account, eventId: id ?? '', version: version ?? '', changes },
      });
      assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
    }
    await run.end();
    // The owner has the last word about two of them.
    for (const e of entries.slice(1)) book.change(book.shown(e), { start: at('09:40'), end: at('10:10') });
    await x.clock.advance(31 * MINUTE);
    const { firings } = await source.poll(w, state, new AbortController().signal);
    const by = firings.map((f) => [(f.event?.['event'] as JsonObject)['title'], x.read((r) => runsOf(r, f))]);
    assert.deepEqual(by.sort(), [
      ['Moved', [run.ctx.run.id]],
      ['Named anew', []],
      ['Taken over', []],
    ]);
    // The key alone says it too, for a circle that goes through another automation.
    const moved = firings.find((f) => (f.event?.['event'] as JsonObject)['title'] === 'Moved');
    assert.ok(moved);
    const behind = () => x.read((r) => [runsOf(r, moved), runsBehindKey(r, moved.key)]);
    assert.deepEqual(behind(), [[run.ctx.run.id], [run.ctx.run.id]]);
    // A matching event and time in the next account must still start the automation.
    x.tx((tx) => tx.prepare('UPDATE accounts SET binding = binding + 1').run([]));
    assert.deepEqual(behind(), [[], []]);
  });

test('trigger.calendar, the calendars of the owner alone, and a whole day where its own calendar is', async (t) => {
  const x = await calendarStart(t);
  const account = await x.link('google', sam);
  const book = x.book(sam);
  // A colleague lets the owner write into theirs, and what begins there begins for the colleague.
  const kim = book.calendar({
    ...{ name: 'Kim', id: 'kim@firm.example', role: 'writer', owner: 'kim@firm.example' },
  });
  // That of a club is nobody's own, and has an address that Google made for it.
  const club = book.calendar({
    ...{ name: 'Club', id: ['club', 'group.calendar.google.com'].join('@'), role: 'writer' },
    owner: 'kim@firm.example',
  });
  const far = book.calendar({ name: 'Far', zone: 'Pacific/Auckland' });
  const source = calendarSource({
    ...{ clock: x.clock, store: () => x.f.host?.store ?? assert.fail('no daemon is there') },
    calendar: x.port('calendar').connector,
  });
  const trigger: Of = { kind: 'calendar', account, before: true, offset: 60 };
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'work', trigger },
    a: automation({ slug: 'soon', trigger }),
  };
  const signal = new AbortController().signal;
  const first = await source.poll(w, null, signal);
  // Midnight in Auckland is noon in Vienna, on the day before.
  book.put({
    title: 'Regatta',
    calendar: far.id,
    start: { date: '2027-01-16' },
    end: { date: '2027-01-17' },
  });
  const noon = { at: '2027-01-15T12:00', zone: 'Europe/Vienna' };
  book.put({ title: 'Of Kim', calendar: kim.id, start: noon });
  book.put({ title: 'Of the club', calendar: club.id, start: noon });
  await x.clock.advance(2 * HOUR + MINUTE);
  const { firings } = await source.poll(w, first.state, signal);
  assert.deepEqual(
    firings.map((f) => (f.event?.['event'] as JsonObject)['title']),
    ['Regatta'],
  );
  const still = await source.confirm?.(
    w,
    firings.map((f) => f.key),
    signal,
  );
  assert.equal(still?.keys.length, 1);
});

for (const p of SERVICES)
  test(`trigger.calendar, an event is known as that of its run before the answer of the service is written down: ${p}`, async (t) => {
    const { x, account } = await sideOf(t, p);
    const source = calendarSource({
      ...{ clock: x.clock, store: () => x.f.host?.store ?? assert.fail('no daemon is there') },
      calendar: x.port('calendar').connector,
    });
    const trigger: Of = { kind: 'calendar', account, before: true, offset: 10 };
    const w: Watch<Of> = {
      ...{ bot: 'primary', slug: 'soon', member: 0, space: 'work', trigger },
      a: automation({ slug: 'soon', trigger }),
    };
    const look = async (state: Json | null) => source.poll(w, state, new AbortController().signal);
    const { state } = await look(null);
    const run = await x.atWork();
    const c = await x.tool(run, 'create', { title: 'Ours', start: { at: '2027-01-15T09:30' } });
    assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
    // As it stands between the moment at which the service has it and the one at which its answer comes.
    x.tx((tx) => tx.prepare("UPDATE actions SET state = 'dispatched', receipt = NULL").run([]));
    await x.clock.advance(21 * MINUTE);
    const [f] = (await look(state)).firings;
    assert.ok(f !== undefined, 'it is found');
    assert.deepEqual(
      x.read((r) => runsOf(r, f)),
      [run.ctx.run.id],
    );
    await run.end();
  });

test('trigger.calendar, a file of the same name in another calendar is another event', async (t) => {
  const { x, dav, home, connect } = await davStart(t);
  const team = dav.calendar('Team', { sharedWith: [] });
  const account = await connect();
  const lines = (title: string) => [`${VIENNA}20270115T150000`, 'DURATION:PT1H', `SUMMARY:${title}`];
  dav.put(home, 'a.ics', lines('Moved'));
  dav.put(team, 'a.ics', lines('Untouched'));
  const facts = factsOf(await x.alone('list', { from: '2027-01-15', to: '2027-01-15' }));
  const [moved, other] = ['Moved', 'Untouched'].map((title) =>
    (facts['events'] as Record<string, string>[]).find((e) => e['title'] === title),
  );
  const run = await x.atWork();
  const c = await x.tool(run, 'update', {
    ...{ account, eventId: moved?.['id'] ?? '', version: moved?.['version'] ?? '' },
    changes: { start: { at: '2027-01-15T09:30' } },
  });
  assert.equal(x.actionOf(c).state, 'confirmed', textOf(c));
  await run.end();
  const behind = (e: Record<string, string> | undefined): string[] =>
    x.read((r) => runsBehindKey(r, `cal:${account}:${e?.['id'] ?? ''}:1:before:10`));
  assert.deepEqual([behind(moved), behind(other)], [[run.ctx.run.id], []]);
});
