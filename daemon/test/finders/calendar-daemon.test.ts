import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FindStateAnswer, FindsAnswer, Noticed, Today } from '@xinu/proto';
import { morningLines } from '../../src/finders/look-back.ts';
import { journeys } from '../../src/finders/travel.ts';
import { calendarDaemon } from '../support/calendar-daemon.ts';
import { until } from '../support/model-lab.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ZONE = 'Europe/Vienna';
const sam = { id: 'sam', email: 'sam@home.example' };
const at = (ms: number) => ({ moment: ms, at: new Date(ms).toISOString().slice(0, 16), zone: 'UTC' });

test('finders.calendar_daemon: two things at once, a birthday and the sheet of a meeting', async (t) => {
  const x = await calendarDaemon(t, () => undefined, { zone: ZONE });
  const { d } = x;
  assert.equal(await d.host.need('finders'), 'ready', d.lines.slice(-8).join(''));
  const book = x.calendars.book(sam);
  const now = (): number => d.host.clock.now();
  const start = now() + 5 * HOUR;
  const guests = [{ address: 'dana@firm.example', name: 'Dana Reed', answer: 'accepted' as const }];
  book.put({ title: 'The offer', start: at(start), end: at(start + HOUR), guests, place: 'Room 4' });
  const dentist = book.put({ title: 'Dentist', start: at(start + 30 * MINUTE), end: at(start + 2 * HOUR) });
  const day = Temporal.Instant.fromEpochMilliseconds(now())
    .toZonedDateTimeISO(ZONE)
    .toPlainDate()
    .add({ days: 2 });
  book.put({
    title: "Ana's birthday",
    start: { date: day.toString() },
    end: { date: day.add({ days: 1 }).toString() },
  });
  const account = await x.calendar('google', sam);

  const all = async (): Promise<Noticed[]> =>
    ((await d.phone.call('GET', '/finds?state=all')) as unknown as FindsAnswer).finds;
  const ran = (): number =>
    Number(
      d.rows("SELECT last_run_at AS at FROM system_jobs WHERE name = 'finders.calendar'")[0]?.['at'] ?? 0,
    );
  const look = async (): Promise<void> => {
    const before = ran();
    await d.waited(31 * MINUTE);
    // The job records last_run_at before awaiting the provider. The cursor advances in the same
    // transaction that replaces the old finding, after the provider returned a complete reading.
    await until('the new calendar reading is committed', () => {
      const started = ran();
      return (
        started > before &&
        d.rows("SELECT 1 FROM cursors WHERE stream='today.events' AND created_at>=?", started).length > 0
      );
    });
  };
  await look();
  const names = async () => (await all()).map((f) => `${f.kind}: ${f.state}`).sort();
  await until('it is found', () => d.rows('SELECT 1 FROM finds').length === 3).catch(async () => {
    throw new Error(
      `${(await names()).join()} ${d.lines
        .filter((l) => /finders/.test(l))
        .slice(-5)
        .join('')}`,
    );
  });
  const sheet = (await all()).find((f) => f.kind === 'meeting') ?? assert.fail('no sheet');
  assert.deepEqual(sheet.lines, ['With Dana Reed (dana@firm.example)', 'Where: Room 4']);
  const conflict = (await all()).find((f) => f.kind === 'conflict') ?? assert.fail('no conflict');
  assert.equal(conflict.title, '“Dentist” is at the same time as “The offer”');
  const today = (await d.phone.call('GET', '/today')) as unknown as Today;
  const rows = today.parts.flatMap((p) => p.rows.map((r) => `${p.name}: ${r.kind}`));
  assert.ok(rows.includes('now: conflict') && rows.includes('people: birthday'), rows.join());

  const cursor = d.rows("SELECT position FROM cursors WHERE stream='today.events'")[0];
  const event =
    (JSON.parse(String(cursor?.['position'])) as { id: string; title: string }[]).find(
      (x) => x.title === 'Dentist',
    )?.id ?? assert.fail();
  const reminders = d.host.port('reminders');
  d.store.tx((tx) =>
    reminders.make(
      tx,
      { space: 'personal', text: 'Bring the forms', when: {}, wait: { account, event, beforeMinutes: 15 } },
      {
        bot: 'primary',
        by: 'owner',
        given: [],
        deviceId: d.phone.id,
        labels: { private: false, untrusted: false, spaces: ['personal'], privateSources: [] },
      },
    ),
  );
  // The owner moves one of the two in another program.
  dentist.start = at(start + 26 * HOUR);
  dentist.end = at(start + 27 * HOUR);
  dentist.version += 1;
  await look();
  await until(
    'it is closed',
    () => d.rows("SELECT 1 FROM finds WHERE kind = 'conflict' AND state = 'closed'").length === 1,
  );
  await look();
  const changes = (await all()).filter((f) => f.kind === 'change');
  assert.equal(changes.length, 1);
  assert.match(changes[0]?.title ?? '', /Dentist moved/);
  const after = (await d.phone.call('GET', '/today')) as unknown as Today;
  assert.equal(after.parts.flatMap((p) => p.rows).filter((r) => r.kind === 'change').length, 1);
  const eta = d.host.port('maps');
  const drives = d.store.tx((t) => eta.eta(t, now(), []));
  const drive = drives.find((x) => x.to === 'Room 4') ?? assert.fail('no request for the meeting');
  d.store.tx((t) => eta.eta(t, now(), [{ key: drive.key, minutes: 40 }]));
  const travel = (await all()).filter((f) => f.kind === 'travel');
  assert.equal(travel.length, 1);
  assert.equal(travel[0]?.clock, drive.at - 40 * MINUTE, 'use the precision of the calendar reading');
  d.store.tx((t) => eta.eta(t, now(), [{ key: drive.key, minutes: 55 }]));
  assert.equal(
    (await all()).find((f) => f.kind === 'travel' && f.state === 'found')?.clock,
    drive.at - 55 * MINUTE,
  );
  const [changedOrigin] = d.store.tx((t) => eta.eta(t, now(), [], 'new-start'));
  assert.notEqual(changedOrigin?.key, drive.key);
  assert.ok(!(await all()).some((f) => f.kind === 'travel' && f.state === 'found'));
  const morning = (since: number) =>
    d.store.readTx((r) =>
      morningLines(r, 'personal', now(), since).items.filter((i) => i.title.includes('Dentist moved')),
    );
  assert.equal(morning(start - 6 * HOUR).length, 1);
  assert.equal(morning(now()).length, 0);
  assert.ok(changes[0]?.lines?.some((l) => l.includes('Bring the forms') && l.includes('follows')));
  const choices = changes[0]?.extra ?? [];
  const holds = choices.filter((c) => c.act === 'hold');
  assert.equal(new Set(holds.map((c) => c.line)).size, 3);
  const lines = changes[0]?.lines ?? [];
  for (const choice of holds)
    assert.equal(choice.label, 'Hold ' + lines[choice.line ?? -1]?.slice('Free at '.length));
  assert.ok(choices.some((c) => c.act === 'remind' && lines[c.line ?? -1]?.includes('Bring the forms')));
  assert.deepEqual(after.parts.flatMap((p) => p.rows).find((r) => r.kind === 'change')?.repairs, choices);
  book.purge(dentist);
  await look();
  const gone = (await all()).filter(
    (f) => f.kind === 'change' && (f.state === 'found' || f.state === 'told'),
  );
  assert.equal(gone.length, 1);
  assert.match(gone[0]?.title ?? '', /no longer|cancelled/);
  // The next poll can be after the old start. A move still matters.
  const meeting = book.entries.find((e) => e.title === 'The offer') ?? assert.fail();
  d.later(4 * HOUR);
  meeting.start = at(start + 6 * HOUR);
  meeting.end = at(start + 7 * HOUR);
  meeting.version += 1;
  await look();
  assert.ok((await all()).some((f) => f.kind === 'change' && f.title.includes('The offer moved')));
  assert.equal(d.script.seen.length, 0, 'no model had a word in it');
});

test('finders.travel: the earlier appointment gives the starting place only in this space', () => {
  const at = Date.UTC(2027, 0, 10, 9);
  const stop = {
    start: at,
    end: at + HOUR,
    place: 'First',
    title: 'One',
    id: '1',
    account: 'calendar',
    space: 'personal',
  };
  const next = { ...stop, id: '2', place: 'Next', start: at + 90 * MINUTE, end: at + 2 * HOUR };
  const [first, second] = journeys([next, stop], at - MINUTE, 'UTC');
  assert.equal(first?.drive.from, undefined);
  assert.equal(second?.drive.from, 'First');
  assert.equal(second?.drive.to, 'Next');
  assert.ok(
    journeys([stop, { ...next, space: 'work' }], at - MINUTE, 'UTC').every((x) => x.drive.from === undefined),
  );
});

test('finders.hold: two free hours are kept at the tap, and go when the owner takes it back', async (t) => {
  const x = await calendarDaemon(t, () => undefined, { zone: ZONE });
  const { d } = x;
  assert.equal(await d.host.need('finders'), 'ready', d.lines.slice(-8).join(''));
  await x.calendar('google', sam);
  const book = x.calendars.book(sam);
  const now = d.host.clock.now();
  d.store.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO finds (id, space, kind, subject, class, state, stage, worth, title, why, fields, evidence,
           labels, prepared, clock, shows_at, ends_at, created_at)
         VALUES ('fnd_01JZ0000000000000000000000', 'personal', 'promise', 's', 'c', 'found', 'found', 0,
           'You told Dana: I will send the plan', 'You wrote this.', '{}', '[]',
           '{"spaces":["personal"],"private":true,"untrusted":true,"privateSources":["acc_1/t"]}', '[]', ?, ?, ?, ?)`,
      )
      .run([now + 10 * 24 * HOUR, now, now + 20 * 24 * HOUR, now]),
  );
  const tap = async (body: object) =>
    (await d.phone.change(
      'POST',
      '/finds/fnd_01JZ0000000000000000000000/state',
      body as never,
    )) as unknown as FindStateAnswer;
  await tap({ state: 'yes', act: 'hold' });
  const held = () => book.entries.filter((e) => e.title.startsWith('Held') && !e.gone);
  await until('it is in the calendar', () => held().length === 1).catch(() => {
    throw new Error(
      d.lines
        .filter((l) => /finders/.test(l))
        .slice(-5)
        .join(''),
    );
  });
  assert.equal(held()[0]?.title, 'Held: You told Dana: I will send the plan');
  assert.deepEqual(held()[0]?.guests, []);
  await until('the owner sees when', () =>
    /kept free on/.test(String(d.rows('SELECT prepared FROM finds')[0]?.['prepared'])),
  );
  await tap({ state: 'not_right' });
  await until('it is out of the calendar', () => held().length === 0);
});
