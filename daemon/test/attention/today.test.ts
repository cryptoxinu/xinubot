import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Today, TodayRow } from '@xinu/proto';
import { attentionModule } from '../../src/attention/module.ts';
import { asToday, lineOf, registerTodayPart } from '../../src/attention/today-parts.ts';
import { todayOf } from '../../src/attention/today.ts';
import { Visibility } from '../../src/gateway/private.ts';
import type { DaemonModule } from '../../src/host.ts';
import { automationApp } from '../support/automation-app.ts';
import { automation, every } from '../support/automations.ts';
import { until } from '../support/model-lab.ts';
import { HOUR, MINUTE, type SchedulerLab, schedulerLab } from '../support/scheduler-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

const row = (id: string, more: Partial<TodayRow> = {}): TodayRow => ({
  ...{ id, kind: 'bill', title: id, actions: [], more: [] },
  ...more,
});

/** Stands for a lane that comes later and has rows of its own. */
const later: DaemonModule = {
  ...{ name: 'later', core: false, requires: [] },
  wire() {
    registerTodayPart('bills', 'due', (_r, space, now) =>
      space === 'personal' ? [row('Water bill', { at: now + HOUR }), row('No day yet')] : [],
    );
    registerTodayPart('birthdays', 'people', (_r, space) => (space === 'work' ? [row('Ana')] : []));
    registerTodayPart('events', 'now', () => {
      throw new Error('no calendar');
    });
  },
};
async function today(lab: SchedulerLab, failed: string[] = []): Promise<Today> {
  const brief = await lab.b.port('brief').compose();
  return lab.b.read((r) =>
    todayOf(r, {
      ...{ now: lab.b.clock.now(), seen: new Visibility(r, lab.b.phone.deviceId), brief },
      ...{ reminders: lab.b.port('reminders'), failed: (name) => void failed.push(name) },
    }),
  );
}
const shape = (day: Today) => day.parts.map((p) => [p.space ?? p.name, p.rows.map((x) => x.title)]);

test('today.compose: the parts stand in their order, what is empty is left out, and one that fails takes nothing with it', async (t) => {
  const lab = await schedulerLab(t, { modules: () => [attentionModule(), later] });
  lab.scripts.answer = (j) => ({ result: 'report', text: `Found by ${j.input.automation}.` });
  const gather = (slug: string, space: string) =>
    automation({ name: slug, slug, trigger: every('25 7 * * *'), delivery: { space, notify: 'brief' } });
  const morning = automation({
    ...{ name: 'The day', slug: 'morning', brief: true, prompt: 'Write about the day.' },
    trigger: every('30 7 * * *'),
  });
  for (const a of [gather('letters', 'personal'), gather('invoices', 'work'), morning]) await lab.make(a);
  // To 07:26 of the next day: gathered, and the morning card has not come yet.
  await lab.pass(22 * HOUR + 24 * MINUTE, 31 * MINUTE);
  await lab.pass(2 * MINUTE, MINUTE);

  const failed: string[] = [];
  const day = await today(lab, failed);
  assert.deepEqual(failed, ['events']);
  assert.deepEqual(shape(day), [
    ['due', ['Water bill', 'No day yet']],
    ['people', ['Ana']],
    ['work', ['invoices']],
    ['personal', ['letters']],
    ['done', ['2 pieces of work were done by itself today']],
  ]);
  assert.equal(day.quiet, false);
  const letters = day.parts.find((p) => p.space === 'personal')?.rows[0] ?? assert.fail();
  assert.equal(letters.why, 'Found by letters.');
  assert.deepEqual([letters.actions, letters.more], [['open'], ['less']]);
  assert.match(letters.on?.cardId ?? '', /^crd_/);
  assert.equal(lab.runs().length, 0, 'no model wrote any of it');
});

test('today.quiet: only what tells and nothing that asks is a quiet day', () => {
  const parts = (name: 'done' | 'due') => [{ name, rows: [row('x')] }];
  assert.equal(asToday(1, [], null).quiet, true);
  assert.equal(asToday(1, parts('done'), null).quiet, true);
  assert.equal(asToday(1, parts('due'), null).quiet, false);
  assert.deepEqual(asToday(1, [{ name: 'due', rows: [] }], row('next')), {
    ...{ asOf: 1, quiet: true, parts: [], next: row('next') },
  });
});

test('today.lines: a long title is one line of 80, and never half a character', () => {
  assert.equal(lineOf(' two\n lines ', 80), 'two lines');
  assert.equal(lineOf('a'.repeat(81), 80).length, 80);
  assert.equal(lineOf(`${'a'.repeat(78)}😀b`, 80), `${'a'.repeat(78)}…`);
  const [part] = asToday(1, [{ name: 'due', rows: [row('b'.repeat(300))] }], null).parts;
  assert.equal(part?.rows[0]?.title.length, 80);
});

const start = async (t: TestContext, hour = 12, minute = 0) => {
  // The owner has not set a phone zone yet, so the calendar follows the host.
  const at = new Date().setHours(hour, minute, 0, 0);
  const x = await wholeDaemon(t, [], { clockOff: at - Date.now() });
  assert.equal(await x.host.need('attention'), 'ready', x.lines.slice(-8).join(''));
  const read = async () => (await x.phone.call('GET', '/today')) as unknown as Today;
  return { x, read, app: automationApp(x.phone), thread: await x.thread() };
};

test('today.route: a phone reads what is due, answers it there, and sees the next thing on a quiet day', async (t) => {
  const { x, read, app, thread } = await start(t);
  const first = await read();
  assert.deepEqual([first.quiet, first.parts, first.next], [true, [], undefined]);

  await x.ask(thread, 'Remind me in 5 minutes to water the plants');
  await x.ask(thread, 'Remind me in 3 days to call Ana');
  const before = await read();
  assert.equal(before.next?.title, 'Call Ana');
  assert.deepEqual(shape(before), [['due', ['Water the plants']]], 'the lines about them wait for nobody');
  assert.deepEqual(before.parts[0]?.rows[0]?.actions, ['open']);

  await x.waited(6 * MINUTE);
  await until(
    'it comes',
    () => x.rows("SELECT 1 FROM cards WHERE kind = 'reminder' AND state = 'open'").length === 1,
  );
  const [due] = (await read()).parts;
  const came = due?.rows[0] ?? assert.fail();
  assert.deepEqual([due?.name, due?.rows.length, came.actions], ['due', 1, ['done', '1h']]);
  await app.reminder(came.on?.slug ?? '', { state: 'done', firingId: came.on?.firingId ?? '' });
  const after = await read();
  assert.deepEqual([after.quiet, after.parts, after.next?.title], [true, [], 'Call Ana']);
  assert.equal(x.script.seen.length, 0, 'no model was asked');
});

test('today.private: what was said in a talk of another device alone is not there', async (t) => {
  const { x, read, thread } = await start(t, 23, 50);
  await x.ask(thread, 'Remind me in 5 minutes to call Ana');
  await x.ask(thread, 'Remind me in 20 minutes to water the plants');
  const make = (to: string): void =>
    x.host.store.tx(
      (w) => void w.prepare('UPDATE threads SET private_to = ? WHERE id = ?').run([to, thread]),
    );
  make(x.phone.id);
  const own = await read();
  assert.equal(own.parts[0]?.rows[0]?.private, true);
  assert.equal(own.next?.private, true);
  make('dev_of_somebody_else');
  const other = await read();
  assert.deepEqual(other.parts, []);
  assert.equal(other.next, undefined);
});
