import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Json } from '@xinu/proto';
import { readAll } from '../../src/connectors/calendar/google.ts';
import { calendarSource } from '../../src/connectors/calendar/trigger.ts';
import type { Trigger } from '../../src/scheduler/automation.ts';
import type { StillTrue } from '../../src/scheduler/registries.ts';
import type { Look, Watch } from '../../src/scheduler/triggers/port.ts';
import { automation } from '../support/automations.ts';
import { BROKEN, SERVICES, type Side, sideOf } from '../support/calendar-became.ts';
import { inTime } from '../support/mcp-start.ts';

// A calendar with more in it than one look reads, and what is asked right before the work, at every service.

type Of = Extract<Trigger, { kind: 'calendar' }>;
const HOUR = 60 * 60_000;
/** The events of 19 January are so near on the 15th that their time has come. */
const LONG_BEFORE = 100 * 60;

function watched({ x, account }: Side) {
  const source = calendarSource({
    ...{ clock: x.clock, store: () => x.f.host?.store ?? assert.fail('no daemon is there') },
    calendar: x.port('calendar').connector,
  });
  const trigger: Of = { kind: 'calendar', account, before: true, offset: LONG_BEFORE };
  const w: Watch<Of> = {
    ...{ bot: 'primary', slug: 'soon', member: 0, space: 'work', trigger },
    a: automation({ slug: 'soon', trigger }),
  };
  const { signal } = new AbortController();
  const look = (state: Json | null): Promise<Look> => inTime(x, source.poll(w, state, signal));
  return {
    look,
    still: (...keys: string[]): Promise<StillTrue> =>
      inTime(x, source.confirm?.(w, keys, signal) ?? assert.fail('it asks nobody')),
    /** Look after look, for as long as there is more. */
    async round(this: void, state: Json | null) {
      const keys: string[] = [];
      for (let looks = 1; ; looks += 1) {
        assert.ok(looks < 20, 'it comes to an end');
        const found = await look(state);
        keys.push(...found.firings.map((f) => f.key));
        state = found.state;
        if (found.more !== true) return { keys, state, looks };
      }
    },
  };
}
const fromOf = (state: Json): number => (state as { from: number }).from;

test('rounds.long, a stop while reading the events of a page leaves the rest unread', async () => {
  const stop = new AbortController();
  const items = Array.from({ length: 500 }, () => ({}));
  let read = 0;
  const listed = readAll(
    { items, all: false, next: 'more', isClean: true },
    () => {
      if (read === 0) setImmediate(() => stop.abort());
      read += 1;
      return null;
    },
    stop.signal,
  );
  await assert.rejects(listed, { name: 'AbortError' });
  assert.ok(read > 0 && read < items.length);
});

for (const p of SERVICES)
  for (const how of ['clear', ...BROKEN] as const)
    test(`rounds.long, a full calendar is read to its end and hides nothing, each event once: ${p}, ${how}`, async (t) => {
      const s = await sideOf(t, p);
      const { look, round } = watched(s);
      const first = await look(null);
      const many = p === 'dav' ? 60 : 500;
      s.many(many);
      if (how !== 'clear') s.breaks(how);
      const found = await round(first.state);
      if (p !== 'dav' && ['clear', 'partial'].includes(how)) assert.ok(found.looks > 1, 'it takes several');
      const isClean = how === 'clear';
      assert.equal(found.keys.length < many, !isClean, `${found.keys.length} were found`);
      assert.equal(
        fromOf(found.state) > fromOf(first.state),
        isClean,
        'the time goes on only once all of it was read',
      );
      s.mend();
      const rest = await round(found.state);
      const all = [...found.keys, ...rest.keys];
      assert.deepEqual([all.length, new Set(all).size], [many, many]);
      assert.ok(fromOf(rest.state) > fromOf(first.state));
      assert.deepEqual((await round(rest.state)).keys, []);
    });

/** What somebody does to "Near" before the work, and whether it still starts it. `later`: nobody can say it now. */
const CASES: Record<string, { does: (s: Side) => void; is: 'still' | 'over' | 'later' }> = {
  clear: { does: () => undefined, is: 'still' },
  removed: { does: (s) => s.remove('Near'), is: 'over' },
  purged: { does: (s) => s.purge('Near'), is: 'over' },
  moved: { does: (s) => s.move('Near'), is: 'over' },
  malformed: { does: (s) => s.spoil('Near'), is: 'later' },
  // It has begun by the time at which the answer comes.
  late: { does: (s) => s.slow((4 * 24 + 4) * HOUR), is: 'over' },
};
for (const p of SERVICES) {
  for (const [name, { does, is }] of Object.entries(CASES))
    test(`rounds.right_before, the event itself says whether it still starts something: ${p}, ${name}`, async (t) => {
      const s = await sideOf(t, p);
      const { look, still } = watched(s);
      const { state } = await look(null);
      s.put('Near');
      const [key = ''] = (await look(state)).firings.map((f) => f.key);
      assert.notEqual(key, '');
      does(s);
      if (is === 'later') await assert.rejects(still(key), /did not answer/);
      else assert.deepEqual(await still(key), { keys: is === 'still' ? [key] : [] });
    });

  test(`rounds.poll, a shut calendar waits while another starts its work: ${p}`, async (t) => {
    const s = await sideOf(t, p);
    const { look } = watched(s);
    const first = await look(null);
    s.put('Far');
    s.move('Far');
    s.put('Near');
    s.shutTeam();
    const titles = (found: Look) => found.firings.map((f) => (f.event?.['event'] as { title: string }).title);
    const partial = await look(first.state);
    assert.deepEqual(titles(partial), ['Near']);
    assert.equal(fromOf(partial.state), fromOf(first.state));
    const again = await look(partial.state);
    assert.deepEqual(again.firings, []);
    s.mend();
    const recovered = await look(again.state);
    assert.deepEqual(titles(recovered), ['Far']);
    assert.ok(fromOf(recovered.state) > fromOf(first.state));
    assert.deepEqual((await look(recovered.state)).firings, []);
  });

  if (p !== 'dav')
    test(`rounds.poll, no calendar can be read without more access: ${p}`, async (t) => {
      const s = await sideOf(t, p);
      const { look } = watched(s);
      const { state } = await look(null);
      s.x.calendars.refuse({ status: 403, body: '{}' }, { times: 10, when: /\/(?:events|calendarView)$/ });
      await assert.rejects(look(state), { reason: 'more_access_needed' });
    });

  test(`rounds.right_before, a calendar that is shut keeps no event of another one from its work: ${p}`, async (t) => {
    const s = await sideOf(t, p);
    const { look, still } = watched(s);
    const { state } = await look(null);
    s.put('Far');
    s.move('Far');
    s.put('Near');
    const by = new Map(
      (await look(state)).firings.map((f) => [(f.event?.['event'] as { title: string }).title, f.key]),
    );
    const [near = '', far = ''] = [by.get('Near'), by.get('Far')];
    s.shutTeam();
    assert.deepEqual(await still(far, near), { keys: [near], later: [far] });
    s.mend();
    assert.deepEqual(await still(far, near), { keys: [far, near] });
  });

  if (p !== 'dav')
    test(`rounds.right_before, no event can be read without more access: ${p}`, async (t) => {
      const s = await sideOf(t, p);
      const { look, still } = watched(s);
      const { state } = await look(null);
      s.put('Far');
      s.move('Far');
      const [key = ''] = (await look(state)).firings.map((f) => f.key);
      assert.notEqual(key, '');
      s.shutTeam();
      await assert.rejects(still(key), { reason: 'more_access_needed' });
    });
}
