import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACK, inbox } from '../support/newcomers.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { STEPS, plus, report, sendDays, shown, switchOff, switchOn, withSteps } from './support/lab.ts';

const changes = (d: { rows(sql: string): Record<string, unknown>[] }): string[] =>
  d
    .rows("SELECT payload FROM events WHERE type = 'numbers.changed' ORDER BY seq")
    .map((x) => String(x['payload']));

test('health.kinds: nothing is taken before a signature, and then only the kinds that it names', async (t) => {
  const d = await wholeDaemon(t, []);
  const { state, to: today } = await shown(d);
  assert.deepEqual([state.kinds, state.holds], [[], false]);
  const days = (['steps', 'sleep', 'pulse', 'training'] as const).map((kind) => ({
    kind,
    day: today,
    value: 60,
  }));
  await assert.rejects(sendDays(d, days), { code: 'conflict' });
  // The device key alone switches nothing on, nor does what was signed for something else.
  await assert.rejects(d.phone.change('PUT', '/health-days/kinds', {}));
  const other = d.phone.own({ kind: 'resume' });
  await assert.rejects(d.phone.change('PUT', '/health-days/kinds', { authority: other as never }));
  assert.deepEqual((await shown(d)).state.kinds, []);

  await switchOn(d, ['steps', 'sleep']);
  await sendDays(d, days);
  const now = await shown(d);
  assert.deepEqual(
    now.days.map((x) => x.kind),
    ['sleep', 'steps'],
  );
  assert.deepEqual(
    d.rows('SELECT kind, unit FROM health_days ORDER BY kind').map((x) => [x['kind'], x['unit']]),
    [
      ['sleep', 'minutes'],
      ['steps', 'count'],
    ],
  );
  // A Mac reads no Apple Health, and a command line is told nothing.
  const mac = d.device('mac');
  mac.daemonPub = d.phone.daemonPub;
  const second = await d.device('phone').pair(d.host.port('pairing').begin().qr);
  await second.enrol(mac.offer({ approve: true }));
  await mac.wait();
  const asked = (await inbox(d.phone)).cards.find((c) => c.body.device?.id === mac.id);
  assert.ok(asked);
  await d.phone.answer(asked.id, ACK);
  await assert.rejects(
    mac.change('POST', '/health-days', await report(d, days)),
    /only a phone reads Apple Health/,
  );
  const cli = d.device('cli');
  await cli.pair(d.host.port('pairing').begin().qr);
  await assert.rejects(cli.call('GET', '/health-days'), { code: 'policy_blocked' });
  assert.ok(
    changes(d).every((x) => !x.includes('60')),
    'an event holds no number',
  );
});

test('health.days, health.no_value: a day sent twice counts once, a later look replaces it, an earlier one does not, and none is no value and no zero', async (t) => {
  const d = await wholeDaemon(t, []);
  const { today } = await withSteps(d);
  const day = plus(today, -1);
  const of = async (): Promise<number | undefined> => (await shown(d)).days.find((x) => x.day === day)?.value;
  const told = changes(d).length;
  await sendDays(d, [{ kind: 'steps', day, value: STEPS }]);
  assert.equal(d.rows('SELECT value FROM health_days WHERE day = ?', day).length, 1);
  assert.equal(changes(d).length, told, 'the same day again changes nothing');

  const readAt = d.host.clock.now();
  await sendDays(d, [{ kind: 'steps', day, value: 7_000 }], { readAt });
  await sendDays(d, [{ kind: 'steps', day, value: 9_000 }], { readAt: readAt - 60_000 });
  assert.equal(await of(), 7_000, 'what was read earlier came later and does not count');

  await sendDays(d, [{ kind: 'steps', day }]);
  assert.equal(await of(), undefined);
  await sendDays(
    d,
    [2, 3, 4].map((n) => ({ kind: 'steps' as const, day: plus(today, -n), value: 0 })),
  );
  const { said, state } = await shown(d);
  assert.deepEqual(said, [{ kind: 'steps', text: 'Steps: nothing came from Health.' }]);
  assert.equal(state.holds, false);
});

test('health.calendar: a day is one of the phone’s own time zone, also when the clocks change, and none that is no day or not over is taken', async (t) => {
  const d = await wholeDaemon(t, []);
  await switchOn(d);
  const now = d.host.clock.now();
  // Its day is one ahead of that in Honolulu for most hours, and never behind it.
  const [east, west] = ['Pacific/Kiritimati', 'Pacific/Honolulu'].map((zone) =>
    Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone).toPlainDate().toString(),
  );
  assert.ok(east !== undefined && west !== undefined && east > west);
  await sendDays(d, [{ kind: 'steps', day: east, value: 10 }], { zone: 'Pacific/Honolulu' });
  assert.equal(d.rows('SELECT day FROM health_days').length, 0, 'that day has not begun where the phone is');
  await sendDays(d, [{ kind: 'steps', day: east, value: 10 }], { zone: 'Pacific/Kiritimati' });
  assert.equal(d.rows('SELECT day FROM health_days').length, 1);

  const year = Number(east.slice(0, 4)) - 1;
  // Two days of 23 and 25 hours, a day that no calendar has, and one before all that is kept.
  const kept = Array.from({ length: 400 }, (_, n) => plus(west, -n)).filter((day) => {
    const { hoursInDay } = Temporal.PlainDate.from(day).toZonedDateTime('Europe/Vienna');
    return hoursInDay !== 24;
  });
  assert.ok(kept.length >= 2, kept.join());
  const days = [...kept, `${year}-02-30`, '2001-01-01'].map((day) => ({
    kind: 'steps' as const,
    day,
    value: 20,
  }));
  await sendDays(d, days, { zone: 'Europe/Vienna' });
  assert.deepEqual(
    d.rows('SELECT day FROM health_days WHERE value = 20 ORDER BY day').map((x) => x['day']),
    kept.toSorted(),
  );
  await assert.rejects(sendDays(d, [], { zone: 'Nowhere/None' }), { code: 'invalid_argument' });
  await sendDays(d, [{ kind: 'steps', day: west, value: 999_999 }]);
  assert.ok(
    !d.rows('SELECT value FROM health_days').some((x) => x['value'] === 999_999),
    'no day has as many',
  );
});

test('health.suspended: off holds at once for what is shown, for a late sending and for a run that has a number, and deletes nothing', async (t) => {
  const d = await wholeDaemon(t, []);
  const { today } = await withSteps(d);
  const late = await report(d, [{ kind: 'steps', day: today, value: 5 }]);
  const before = changes(d).length;
  await switchOff(d);
  assert.equal(changes(d).length, before + 1, 'each app is told, and lets go of what it shows');
  const now = await shown(d);
  assert.deepEqual([now.state.kinds, now.days, now.said, now.state.holds], [[], [], [], true]);
  await assert.rejects(d.phone.change('POST', '/health-days', late), { code: 'conflict' });
  await switchOn(d);
  await assert.rejects(d.phone.change('POST', '/health-days', late), { code: 'conflict' });
  assert.equal((await shown(d)).days.length, 4);
  // What was signed for a state of the switch that is over switches nothing on.
  const { revision } = (await shown(d)).state;
  const authority = d.phone.own({ kind: 'health_kinds', revision, kinds: ['pulse'] });
  await assert.rejects(d.phone.change('PUT', '/health-days/kinds', { authority: authority as never }), {
    code: 'conflict',
  });
});
