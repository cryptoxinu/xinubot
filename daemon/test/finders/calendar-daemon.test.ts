import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { FindStateAnswer, FindsAnswer, Noticed, Today } from '@xinu/proto';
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
  await x.calendar('google', sam);

  const all = async (): Promise<Noticed[]> =>
    ((await d.phone.call('GET', '/finds?state=all')) as unknown as FindsAnswer).finds;
  const ran = (): number =>
    Number(
      d.rows("SELECT last_run_at AS at FROM system_jobs WHERE name = 'finders.calendar'")[0]?.['at'] ?? 0,
    );
  const look = async (): Promise<void> => {
    const before = ran();
    await d.waited(31 * MINUTE);
    await until('it has looked', () => ran() > before);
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

  // The owner moves one of the two in another program.
  dentist.start = at(start + 26 * HOUR);
  dentist.end = at(start + 27 * HOUR);
  dentist.version += 1;
  await look();
  await until(
    'it is closed',
    () => d.rows("SELECT 1 FROM finds WHERE kind = 'conflict' AND state = 'closed'").length === 1,
  );
  assert.equal(d.script.seen.length, 0, 'no model had a word in it');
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
        `INSERT INTO finds (id, space, kind, subject, class, state, stage, worth, title, why, named_by, fields, evidence,
           labels, prepared, clock, shows_at, ends_at, created_at)
         VALUES ('fnd_01JZ0000000000000000000000', 'personal', 'promise', 's', 'c', 'found', 'found', 0,
           'You told Dana: I will send the plan', 'You wrote this.', 'code', '{}', '[]',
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
