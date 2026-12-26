import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, NoticeCard, QuestionCard } from '@xinu/proto';
import { partsOf } from '../../src/reminders/dayparts.ts';
import { automationApp } from '../support/automation-app.ts';
import { calls, says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

async function start(t: TestContext, turns: Turn[] = []) {
  const x = await wholeDaemon(t, turns);
  assert.equal(await x.host.need('attention'), 'ready', x.lines.slice(-8).join(''));
  const thread = await x.thread();
  return {
    ...{ x, app: automationApp(x.phone), thread },
    says: async (words: string) => {
      assert.equal(await x.ask(thread, words), 'succeeded');
      return last(x);
    },
  };
}
const notices = (x: WholeDaemon) =>
  x.rows("SELECT id, state, body FROM cards WHERE kind = 'notice' ORDER BY id").map((c) => ({
    ...{ id: String(c['id']), state: String(c['state']) },
    ...(JSON.parse(String(c['body'])) as NoticeCard),
  }));
const last = (x: WholeDaemon) => notices(x).at(-1) ?? assert.fail('no line was shown');
const question = (x: WholeDaemon) => {
  const [q] = x.rows("SELECT id, body FROM cards WHERE kind = 'question' ORDER BY id DESC LIMIT 1");
  return { id: String(q?.['id']), ...(JSON.parse(String(q?.['body'])) as QuestionCard) };
};
const partsIn = (x: WholeDaemon) => partsOf(x.host.store.ownerState({ key: 'dayparts' })[0]?.value);
/** The owner's own day, two days ahead, so that no hour of it has gone. */
const dayAhead = (x: WholeDaemon, days = 2): string => {
  const [zone] = x.rows('SELECT time_zone FROM devices WHERE time_zone IS NOT NULL ORDER BY id LIMIT 1');
  return Temporal.Instant.fromEpochMilliseconds(x.host.clock.now() + days * DAY)
    .toZonedDateTimeISO(String(zone?.['time_zone'] ?? 'UTC'))
    .toPlainDate()
    .toString();
};

test('reminders.line_full: a bare hour has the other half as one tap, one revision, and Undo', async (t) => {
  const { x, app, says } = await start(t);
  const made = await says('Remind me every Monday at 5 to run');
  assert.deepEqual([made.actions, made.other], [['other', 'undo', 'open'], { label: '05:00 instead' }]);
  const clock = async (): Promise<string> => (await app.upcoming())[0]?.local.slice(11) ?? '';
  assert.equal(await clock(), '17:00');
  await x.phone.answer(made.id, { action: 'other' });
  assert.equal(await clock(), '05:00');
  assert.match(last(x).text, /^“Run” now comes every Monday at 05:00/);
  await assert.rejects(x.phone.answer(made.id, { action: 'other' }), /conflict/, 'one tap, one revision');
  await x.phone.answer(last(x).id, { action: 'undo' });
  assert.equal(await clock(), '17:00');
  assert.equal((await says('Remind me every Monday at 17:00 to swim')).other, undefined);
  assert.equal(x.script.seen.length, 0);
});

test('reminders.changes: over the talk, one that repeats is paused, goes on, leaves days out and changes its rule', async (t) => {
  const { x, app, says } = await start(t);
  await says('Remind me every Monday at 17:00 to run');
  const days = async () => (await app.upcoming()).map((f) => f.local.slice(0, 10));
  const [first = '', second = '', third = ''] = await days();
  assert.equal((await says('pause it')).text, '“Run” is paused until you let it go on.');
  assert.deepEqual(await days(), []);
  assert.match((await says('go on with it')).text, /^“Run” goes on\. The next is on Monday/);
  assert.deepEqual((await days()).slice(0, 2), [first, second]);
  assert.match((await says('every other week instead')).text, /^“Run” now comes every 2 weeks on Monday/);
  assert.deepEqual((await days()).slice(0, 2), [first, third]);
  await x.phone.answer(last(x).id, { action: 'undo' });
  assert.deepEqual((await days()).slice(0, 2), [first, second]);

  // All of them, or only this one: the line has the other as one tap.
  const ended = await says('cancel that');
  assert.match(ended.text, /^Ended “Run”, every Monday at 17:00/);
  assert.deepEqual([ended.other, await days()], [{ label: 'Only skip this one' }, []]);
  await x.phone.answer(ended.id, { action: 'other' });
  assert.equal((await days())[0], second);
  assert.match(last(x).text, /^“Run” is left out this time\. The next is on Monday/);
  await x.phone.answer(last(x).id, { action: 'other' });
  assert.deepEqual(await days(), []);
  assert.equal(x.script.seen.length, 0);
});

test('reminders.nag: "until it is done" in the owner’s words is kept by code', async (t) => {
  const { x, app, says } = await start(t);
  const made = await says('Remind me in 20 minutes to take the pill until it is done');
  assert.match(made.text, /It comes again every 30 minutes until you say that it is done/);
  assert.ok((await app.upcoming()).some((f) => f.nags !== undefined));
  assert.equal(x.script.seen.length, 0);
});

test('reminders.app: words, typed changes and words for later over the routes, and what is not read says so', async (t) => {
  const { x, app } = await start(t);
  const made = await app.remind({ words: 'Remind me every Tuesday at 6 to stretch' });
  assert.match(made.line, /every Tuesday at 18:00/);
  assert.equal(made.other?.label, '06:00 instead');
  const change = (body: JsonObject) => app.reminder(made.slug, { state: 'change', ...body });
  const turned = await change({ change: made.other?.change as unknown as JsonObject });
  assert.match(turned.line, /^“Stretch” now comes every Tuesday at 06:00/);
  assert.match((await change({ words: 'only on weekdays' })).line, /every weekday at 06:00/);
  const [first] = await app.upcoming();
  assert.match((await change({ change: { pause: {} } })).line, /is paused/);
  await change({ change: { resume: true } });
  const ended = await change({ change: { end: 'all' }, firingId: first?.firingId ?? '' });
  assert.deepEqual(ended.other, { label: 'Only skip this one', change: { end: 'occurrence' } });
  const back = await change({ change: { end: 'occurrence' }, firingId: first?.firingId ?? '' });
  assert.match(back.line, /is left out this time/);
  assert.notEqual((await app.upcoming())[0]?.firingId, first?.firingId);

  for (const [body, message] of [
    [{ words: 'only when it rains' }, /unsupported/],
    [{ change: { done: true, resume: true } }, /invalid_argument/],
    [{ change: {} }, /invalid_argument/],
    [{ change: { done: true }, words: 'done' }, /invalid_argument/],
    [{ change: { skip: { from: '2031-01-01', to: '2030-01-01' } } }, /invalid_argument/],
  ] as const)
    await assert.rejects(change(body as unknown as JsonObject), message, JSON.stringify(body));
  await assert.rejects(app.remind({ words: 'Ich will schwimmen' }), /unsupported/);
  await assert.rejects(app.remind({ words: 'Remind me in 5 minutes to go', at: '5m' }), /invalid_argument/);

  const once = await app.remind({ text: 'Call Ana', at: '20m' });
  const [come] = (await app.upcoming()).filter((f) => f.slug === once.slug);
  await x.waited(21 * MINUTE);
  await until('it comes', () => x.rows("SELECT id FROM cards WHERE kind = 'reminder'").length === 1);
  const later = await app.reminder(once.slug, {
    ...{ state: 'snooze', words: 'in 2 hours', firingId: come?.firingId ?? '' },
  });
  assert.ok(Math.abs((later.nextAt ?? 0) - x.host.clock.now() - 120 * MINUTE) < 2 * MINUTE);
  assert.equal(x.script.seen.length, 0);
});

test('reminders.learn: three corrections alike move a part, a bare hour and a day alone, each said once with Undo', async (t) => {
  const { x, app } = await start(t);
  const taught = () => notices(x).filter((n) => n.code === 'daypart_changed');
  const day = dayAhead(x);
  const name = Temporal.PlainDate.from(day).toLocaleString('en-GB', { weekday: 'long' });
  const correct = async (words: string, time: string) => {
    const made = await app.remind({ words: `Remind me on ${name}${words} to go` });
    await app.reminder(made.slug, { state: 'edit', at: `${day}T${time}` });
    return made;
  };
  const stays = await app.remind({ words: `Remind me on ${name} morning to wait` });
  for (const time of ['07:05', '07:00']) await correct(' morning', time);
  await correct(' morning', '19:00');
  assert.deepEqual([taught(), partsIn(x).times.morning], [[], '08:00'], 'two do not, nor one in the evening');
  await correct(' morning', '07:20');
  assert.equal(partsIn(x).times.morning, '07:00');
  assert.equal(taught().length, 1);
  assert.match(taught()[0]?.text ?? '', /so from now on “morning” means 07:00/);
  const old = (await app.upcoming()).find((f) => f.slug === stays.slug);
  assert.equal(old?.local.slice(11), '08:00', 'what is set already keeps its time');
  await x.phone.answer(taught()[0]?.id ?? '', { action: 'undo' });
  assert.equal(partsIn(x).times.morning, '08:00');

  for (let n = 0; n < 3; n++) await correct(' at 5', '05:00');
  assert.deepEqual([partsIn(x).otherHalf, taught().length], [[5], 2]);
  for (const time of ['09:30', '09:40', '09:20']) await correct('', time);
  assert.deepEqual([partsIn(x).dayAlone, taught().length], [{ personal: '09:30' }, 3]);
  await x.phone.answer(taught().at(-1)?.id ?? '', { action: 'undo' });
  assert.deepEqual(partsIn(x).dayAlone, {});
  assert.equal(x.script.seen.length, 0);
});

const remind = (args: JsonObject): Turn =>
  calls({ name: 'tool_call', args: { op: 'call', name: 'schedule', operation: 'remind', args } });

test('reminders.checked_form: a model’s form counts only when it matches the owner’s words, and else a card asks', async (t) => {
  const day = (n: number) => Temporal.PlainDate.from(ahead).add({ days: n }).toString();
  let ahead = '2027-01-01';
  const weekday = () => Temporal.PlainDate.from(ahead).toLocaleString('de-DE', { weekday: 'long' });
  const { x, app, thread } = await start(t);
  ahead = dayAhead(x);
  const words = `am ${weekday()} um 9`;
  const said = { hour: 9, bare: true, day: ahead, words };
  const german = `Erinnere mich ${words} an Zahnarzt anrufen`;
  x.script.add(
    remind({ text: 'Zahnarzt anrufen', said }),
    says('Ist notiert.'),
    remind({ text: 'Zahnarzt anrufen', said: { ...said, day: day(1) } }),
    says('Die Karte fragt.'),
    remind({ text: 'Zahnarzt anrufen', said: { ...said, hour: 8 } }),
    says('Die Karte fragt.'),
    remind({ text: 'Zahnarzt anrufen', said: { ...said, words: 'am Freitag um 7 oder so' } }),
    says('Das ging nicht.'),
  );
  assert.equal(await x.ask(thread, german), 'succeeded', x.lines.slice(-8).join(''));
  const [made] = await app.upcoming();
  assert.equal(made?.local, `${ahead}T09:00`);
  assert.equal(last(x).code, 'reminder_made');
  assert.equal(
    x.rows("SELECT provenance FROM automations WHERE substr(slug, 1, 2) = 'r-'")[0]?.['provenance'],
    'user',
  );

  assert.equal(await x.ask(thread, german), 'succeeded');
  assert.equal((await app.upcoming()).length, 1, 'another day than they named: nothing is made');
  assert.match(question(x).prompt, /^Is this right\? “Zahnarzt anrufen”, on /);
  assert.deepEqual(question(x).options, ['Yes', 'Change']);
  await x.phone.answer(question(x).id, { option: 'Yes' });
  assert.deepEqual(
    (await app.upcoming()).map(({ local }) => local),
    [`${ahead}T09:00`, `${day(1)}T09:00`],
  );
  assert.equal(await x.ask(thread, german), 'succeeded');
  await x.phone.answer(question(x).id, { option: 'Change' });
  assert.equal(last(x).text, 'Nothing was set. Say when it should come.');
  assert.equal(await x.ask(thread, german), 'succeeded');
  assert.equal((await app.upcoming()).length, 2);
  assert.match(x.script.seen.at(-1)?.blocks.at(-1)?.body ?? '', /not in the owner/);
});
