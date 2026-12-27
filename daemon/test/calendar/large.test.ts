import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { type TestContext, test } from 'node:test';
import type { Json } from '@xinu/proto';
import { type Side as When, runsBehind } from '../../src/connectors/calendar/started-by.ts';
import { calendarSource } from '../../src/connectors/calendar/trigger.ts';
import type { Reader } from '../../src/engine/rows.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import type { FoundFiring, Watch } from '../../src/scheduler/triggers/port.ts';
import { automation } from '../support/automations.ts';
import { type CalendarTest, calendarStart } from '../support/calendar-start.ts';
import { DAY } from '../support/calendar-stops.ts';
import { DANA, SERVICES, type ServiceName } from '../support/calendar-became.ts';
import { VIENNA, davStart } from '../support/dav-start.ts';
import { sam } from '../support/fake-auth/profiles.ts';
import { inTime } from '../support/mcp-start.ts';

// A calendar with ten thousand events in two days. The daemon has one thread, and its store one writer, so whatever keeps
// either for long stops every conversation (R-633). What is measured here stands beside its limit there. The limits are far
// above what a run takes, for a machine that is busy.

type Of = Extract<Trigger, { kind: 'calendar' }>;
const MANY = 10_000;
const HOLDS_MS = 2_000;
/** What an invitation says of itself, about as long as the ones that a meeting service writes. */
const NOTES = 'Join the meeting from your computer or telephone. '.repeat(16);
/** They begin at eight in the morning, two in each second. */
const startOf = (n: number): number => Date.parse(`${DAY}T07:00:00Z`) + Math.floor(n / 2) * 1000;
const HOUR = 60 * 60_000;

/** The account of a service with so many invitations in it. */
async function full(t: TestContext, p: ServiceName): Promise<{ x: CalendarTest; account: string }> {
  if (p === 'dav') {
    const { x, dav, home, connect } = await davStart(t);
    for (let n = 0; n < MANY; n += 1) {
      const at = new Date(startOf(n) + HOUR).toISOString().slice(11, 19).replaceAll(':', '');
      dav.put(home, `talk-${n}.ics`, [
        ...[`${VIENNA}${DAY.replaceAll('-', '')}T${at}`, 'DURATION:PT1H', `SUMMARY:Talk ${n}`],
        ...[`DESCRIPTION:${NOTES}`, `ORGANIZER:mailto:${DANA}`],
      ]);
    }
    return { x, account: await connect() };
  }
  const x = await calendarStart(t);
  const account = await x.link(p, sam);
  const book = x.book(sam);
  book.page = 1000;
  const zone = 'Europe/Vienna';
  for (let n = 0; n < MANY; n += 1) {
    const [at, moment] = [`${DAY}T08:00`, startOf(n)];
    book.put({
      ...{ title: `Talk ${n}`, notes: NOTES, start: { at, zone, moment } },
      ...{ end: { at, zone, moment: moment + HOUR } },
      ...{ by: DANA, guests: [{ address: sam.email, answer: 'none' as const }] },
    });
  }
  return { x, account };
}
/** So long the thread was busy with one thing at the most. */
async function longest<T>(t: TestContext, what: string, most: number, work: () => Promise<T>): Promise<T> {
  const delay = monitorEventLoopDelay({ resolution: 10 });
  const from = performance.now();
  delay.enable();
  const out = await work();
  delay.disable();
  const ms = delay.max / 1e6;
  t.diagnostic(
    `${what}: ${(performance.now() - from).toFixed(0)} ms, at most ${ms.toFixed(0)} ms at a stretch`,
  );
  assert.ok(ms < most, `${what} kept the thread for ${ms.toFixed(0)} ms, and ${most} is the most`);
  return out;
}

for (const p of SERVICES)
  test(`calendar.large: ten thousand events are all found, each once, and hold up nobody: ${p}`, async (t) => {
    const { x, account } = await full(t, p);
    const store = () => x.f.host?.store ?? assert.fail('no daemon is there');
    const source = calendarSource({ clock: x.clock, store, calendar: x.port('calendar').connector });
    // Their time has come: four days and four hours before the event.
    const trigger: Of = { kind: 'calendar', account, before: true, offset: 100 * 60 };
    const w: Watch<Of> = {
      ...{ bot: 'primary', slug: 'soon', member: 0, space: 'work', trigger },
      a: automation({ slug: 'soon', trigger }),
    };
    // As if the watch had begun before any of them was there.
    const { signal } = new AbortController();
    const binding = x.read((r) => r.prepare('SELECT binding FROM accounts WHERE id = ?').get([account]));
    let state: Json = {
      binding: Number(binding?.['binding']),
      from: x.clock.now() - 1,
      known: [],
      next: null,
    };
    const all: FoundFiring[] = [];
    let looks = 0;
    await longest(t, 'every look', HOLDS_MS, async () => {
      for (let more = true; more; looks += 1) {
        assert.ok(looks < 10, 'it comes to an end');
        const found = await inTime(x, source.poll(w, state, signal));
        all.push(...found.firings);
        [state, more] = [found.state, found.more === true];
      }
    });
    t.diagnostic(`looks: ${looks}`);
    t.diagnostic(`what the watch keeps: ${JSON.stringify(state).length} characters`);
    assert.deepEqual([all.length, new Set(all.map((f) => f.key)).size], [MANY, MANY]);

    // As many as the Watcher writes at a time, with who stands behind each and whether it is one too many.
    const from = performance.now();
    const over = x.tx((tx) =>
      all.slice(0, 100).map((f) => {
        if (typeof f.byRun === 'function') assert.deepEqual(f.byRun(tx), []);
        return f.mayNot?.(tx) ?? null;
      }),
    );
    const ms = performance.now() - from;
    t.diagnostic(`a hundred firings: ${ms.toFixed(0)} ms`);
    assert.ok(ms < HOLDS_MS);
    assert.deepEqual([over.filter((o) => o === null).length, over.at(-1)], [3, 'too_many']);
  });

test('calendar.large: ten thousand changes of the past years are gone through once for all that is found', async (t) => {
  const x = await calendarStart(t);
  const account = await x.link('google', sam);
  const tag = '0123abcd';
  x.tx((tx) => {
    const put = tx.prepare(
      `INSERT INTO actions (id, run_id, step_id, bot, space, tool, operation, account, binding, target, machine,
         payload_blob, digest, labels, facts, policy_version, decision, epoch, state, dispatched_at, receipt,
         expires_at, created_at)
       VALUES (?, ?, 'stp', 'primary', 'work', 'calendar', ?, ?, 1, ?, 'mac', 'x', 'x', '{}', '{}', 1, '{}', 1,
         ?, 1, ?, 0, 0)`,
    );
    for (let n = 0; n < MANY; n += 1) {
      const [isNew, isLost] = [n % 2 === 0, n % 20 === 0];
      const target = isNew
        ? { calendarId: 'c', mark: `${n}`.padStart(32, '0') }
        : { calendarId: 'c', eventId: `e${n}`, after: { title: 'Talk' } };
      const receipt = isLost ? null : JSON.stringify({ ref: { account, event: `${tag}.e${n}` } });
      put.run([
        ...[`act_${String(n).padStart(26, '0')}`, `run_${String(n).padStart(26, '0')}`],
        ...[isNew ? 'create' : 'update', account, JSON.stringify(target)],
        ...[isLost ? 'unconfirmed' : 'confirmed', receipt],
      ]);
    }
  });
  const behind = (r: Reader, n: number, side: When): string[] =>
    runsBehind(r, { id: `${tag}.e${n}`, accountId: account, seriesId: null }, side);
  const from = performance.now();
  const found = x.read((r) => Array.from({ length: 100 }, (_, n) => behind(r, 2 * n + 2, 'before').length));
  const ms = performance.now() - from;
  t.diagnostic(`a hundred questions: ${ms.toFixed(0)} ms`);
  assert.ok(ms < HOLDS_MS, `${ms.toFixed(0)} ms`);
  // Those without a receipt are known by their number alone, and these events do not have it.
  assert.equal(found.filter((n) => n === 1).length, 90);
});
