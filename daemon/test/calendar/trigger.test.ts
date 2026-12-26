import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Json, JsonObject } from '@xinu/proto';
import { rowOf } from '../../src/connections/rows.ts';
import type { Account } from '../../src/connections/types.ts';
import { type CalendarEvent, type Look, eventId } from '../../src/connectors/calendar/index.ts';
import { calendarSource, runsBehindKey } from '../../src/connectors/calendar/trigger.ts';
import type { Reader } from '../../src/engine/rows.ts';
import { XinuError } from '../../src/errors.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import { type Watch, registerBehindKey, registerTriggerSource } from '../../src/scheduler/triggers/port.ts';
import { automation } from '../support/automations.ts';
import { calendarStart, factsOf, textOf } from '../support/calendar-start.ts';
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
  looks = 0;
  /** What happens right before this look. */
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
  list(_: Account, r: { start: number; end: number }): Promise<Look> {
    this.looks += 1;
    this.at.get(this.looks)?.();
    const events = this.events.filter(
      (e) => e.startUtc < r.end && (e.endUtc > r.start || e.startUtc >= r.start),
    );
    const { failed, partly, names, isListed, ofNobody } = this;
    const notWhole = new Set(
      [...names].filter(([, x]) => [...failed, ...partly].includes(x)).map(([k]) => k),
    );
    return Promise.resolve({
      events: events
        .filter((e) => !failed.includes(names.get(e.calendarId) ?? '') && !this.lost.has(e.title))
        .map((e) => ({ ...e })),
      ...{ failed, partly, names, notWhole, isListed, ofNobody },
      isWhole: isListed && notWhole.size === 0,
    });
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
  await lab.make(watches('one', before(10)));
  await lab.make(watches('two', before(20)));
  await lab.pass(MINUTE);
  // Its model has nothing for the owner in this lab, so this is how a run ends that did its work.
  const RAN = 'nothing_to_do';
  /** What the work of this automation has put into the calendar, as its receipt says it. */
  let made = 0;
  const makes = (slug: string, title: string, minutes: number): void => {
    const e = diary.put(title, from + minutes * MINUTE);
    const by = lab.all(slug).findLast((o) => o.state === RAN) ?? assert.fail(`${slug} has not run`);
    const receipt = { ref: { account: ACCOUNTS.calendar, event: e.id } };
    lab.b.tx((x) => {
      const run = x
        .prepare("SELECT id FROM runs WHERE occurrence_id = ?1 OR request_ref = 'occ:' || ?1")
        .get([by.id]);
      x.prepare(
        `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, account, binding, target, machine,
           payload_blob, digest, labels, facts, policy_version, decision, epoch, state, receipt, expires_at, created_at)
         VALUES (?, ?, 'stp', 'primary', 'personal', 'calendar', 'create', ?, 1, '{}', 'mac', 'x', 'x', '{}', '{}', 1,
           '{}', 1, 'confirmed', ?, 0, 0)`,
      ).run([
        ...[`act_${String((made += 1)).padStart(26, '0')}`, String(run?.['id'])],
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
  assert.deepEqual([became('one', 'first'), became('two', 'first')], [[RAN], [RAN]]);
  // What the one has made starts the other one, and not itself.
  makes('one', 'second', 120);
  await lab.pass(60 * MINUTE, MINUTE);
  assert.deepEqual([became('one', 'second'), became('two', 'second')], [['chain'], [RAN]]);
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
      firings.map((f) => [(f.event?.['event'] as JsonObject)['title'], [f.byRun ?? []].flat()]),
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
    const by = firings.map((f) => [(f.event?.['event'] as JsonObject)['title'], [f.byRun ?? []].flat()]);
    assert.deepEqual(by.sort(), [
      ['Moved', [run.ctx.run.id]],
      ['Named anew', []],
      ['Taken over', []],
    ]);
    // The key alone says it too, for a circle that goes through another automation.
    const moved = firings.find((f) => (f.event?.['event'] as JsonObject)['title'] === 'Moved');
    assert.deepEqual(
      x.read((r) => runsBehindKey(r, moved?.key ?? '')),
      [run.ctx.run.id],
    );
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
