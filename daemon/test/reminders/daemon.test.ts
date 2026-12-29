import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { NoticeCard, QuestionCard } from '@xinu/proto';
import type { KnownLine } from '../../src/memory/known-lines.ts';
import { partsOf } from '../../src/reminders/dayparts.ts';
import { automationApp } from '../support/automation-app.ts';
import { says } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { letIn } from '../support/strangers.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

const MINUTE = 60_000;

async function start(t: TestContext, turns: Turn[] = []) {
  const x = await wholeDaemon(t, turns);
  assert.equal(await x.host.need('attention'), 'ready', x.lines.slice(-8).join(''));
  return { x, app: automationApp(x.phone), thread: await x.thread() };
}
const notices = (x: WholeDaemon) =>
  x.rows("SELECT id, state, body FROM cards WHERE kind = 'notice' ORDER BY id").map((c) => ({
    ...{ id: String(c['id']), state: String(c['state']) },
    ...(JSON.parse(String(c['body'])) as NoticeCard),
  }));
const last = (x: WholeDaemon) => notices(x).at(-1) ?? assert.fail('no line was shown');
const open = (x: WholeDaemon): number =>
  x.rows("SELECT id FROM cards WHERE kind = 'reminder' AND state = 'open'").length;

test('reminders.said: made, moved, put off and done in the owner’s own words, with no request to a model', async (t) => {
  const { x, app, thread } = await start(t);
  assert.equal(await x.ask(thread, 'Remind me in 20 minutes to water the plants'), 'succeeded');
  assert.equal(last(x).code, 'reminder_made');
  assert.match(last(x).text, /^Reminder set for .+ It says: “Water the plants”\.$/);
  const [first] = await app.upcoming();
  assert.equal(first?.text, 'Water the plants');

  assert.equal(await x.ask(thread, 'an hour later'), 'succeeded');
  assert.equal(last(x).code, 'reminder_changed');
  assert.match(last(x).text, /^“Water the plants” now comes on /);
  const moved = (await app.upcoming())[0] ?? assert.fail();
  assert.equal(moved.at - (first?.at ?? 0), 60 * MINUTE);
  await x.phone.answer(last(x).id, { action: 'undo' });
  assert.equal((await app.upcoming())[0]?.at, first?.at, 'Undo brings the old time back');

  await x.waited(21 * MINUTE);
  await until('it comes', () => open(x) === 1);
  // It comes in the talk that all reminders share, and is answered there.
  const [card] = x.rows("SELECT thread_id FROM cards WHERE kind = 'reminder'");
  const there = String(card?.['thread_id']);
  assert.equal(await x.ask(there, 'in 10 minutes'), 'succeeded');
  assert.match(last(x).text, /^“Water the plants” comes again on /);
  assert.equal(open(x), 0, 'the card has its answer');
  await x.waited(11 * MINUTE);
  await until('it comes again', () => open(x) === 1);
  assert.equal(await x.ask(there, 'done'), 'succeeded');
  assert.equal(last(x).text, '“Water the plants” is done.');
  assert.deepEqual([await app.upcoming(), open(x)], [[], 0]);
  assert.equal(x.script.seen.length, 0, 'no model was asked');
});

test('reminders.whole: a second order behind a reminder is heard by the model, and code makes none of the two', async (t) => {
  const { x, app, thread } = await start(t, [says('Both, one after the other.'), says('And these.')]);
  for (const [n, words] of [
    'Remind me tomorrow at 9 to call the bank and book a table for two tonight',
    'Remind me tomorrow at 9 to send Sam the contract and draft it for me',
  ].entries()) {
    assert.equal(await x.ask(thread, words), 'succeeded');
    assert.equal(x.script.seen.length, n + 1, words);
    assert.ok(JSON.stringify(x.script.seen.at(-1)).includes(words), 'the whole sentence is in the request');
  }
  assert.deepEqual([await app.upcoming(), notices(x)], [[], []]);
});

test('reminders.said: found by its words and cancelled, and what is not sure goes to the model', async (t) => {
  const { x, app, thread } = await start(t, [says('When shall I remind you?'), says('What is done?')]);
  await x.ask(thread, 'Remind me in 2 hours to call the dentist');
  await x.ask(thread, 'Remind me in 3 hours to call the bank');
  assert.equal(x.script.seen.length, 0);

  await x.ask(thread, 'Remind me to call Ana');
  assert.equal(x.script.seen.length, 1, 'it has no time');
  await x.ask(thread, 'done');
  assert.equal(x.script.seen.length, 2, 'the bot has spoken since, so this answers the bot');
  // Two have that word, so one card asks which, and nothing is guessed.
  await x.ask(thread, 'forget the call reminder');
  const asked = () => {
    const [q] = x.rows("SELECT id, state, body FROM cards WHERE kind = 'question' ORDER BY id DESC LIMIT 1");
    const { prompt, options } = JSON.parse(String(q?.['body'])) as QuestionCard;
    return { id: String(q?.['id']), state: q?.['state'], prompt, options: options ?? [] };
  };
  assert.equal(asked().prompt, 'Which reminder do you mean?');
  assert.deepEqual(
    asked().options.map((o) => o.split(', ')[0]),
    ['Call the dentist', 'Call the bank', 'None of these'],
  );
  assert.equal((await app.upcoming()).length, 2);
  await x.phone.answer(asked().id, { option: 'None of these' });
  assert.deepEqual([asked().state, (await app.upcoming()).length], ['resolved', 2]);
  await x.ask(thread, 'forget the call reminder');
  await x.phone.answer(asked().id, { option: asked().options[1] ?? '' });
  assert.equal(last(x).text, '“Call the bank” is cancelled and will not come again.');
  await x.phone.answer(last(x).id, { action: 'undo' });
  assert.equal((await app.upcoming()).length, 2);

  await x.ask(thread, 'forget the dentist reminder');
  assert.equal(last(x).text, '“Call the dentist” is cancelled and will not come again.');
  assert.deepEqual(
    (await app.upcoming()).map((f) => f.text),
    ['Call the bank'],
  );
  await x.phone.answer(last(x).id, { action: 'undo' });
  assert.equal((await app.upcoming()).length, 2);
  assert.equal(x.script.seen.length, 2);
});

test('reminders.said: "done" answers what the bot said last, also when the clock was put back since', async (t) => {
  const { x, app, thread } = await start(t, [says('Once upon a time.'), says('What is done?')]);
  // No request may be older than the daemon.
  x.setClock(3 * 60 * MINUTE);
  await x.ask(thread, 'Remind me in 2 hours to call the dentist');
  assert.equal(last(x).code, 'reminder_made');
  x.setClock(-60 * MINUTE);
  await x.ask(thread, 'Tell me a story');
  await x.ask(thread, 'done');
  assert.equal(x.script.seen.length, 2, 'the bot has spoken since, so this answers the bot');
  assert.equal((await app.upcoming()).length, 1);
});

test('reminders.said: a device that the owner has not called theirs yet has no such way', async (t) => {
  const { x, thread } = await start(t, [says('I cannot do that yet.')]);
  const second = await letIn(x, x.phone, 'phone');
  const run = (await second.send(thread, 'Remind me in 20 minutes to water the plants'))['runId'] as string;
  assert.equal(await x.settled(run), 'succeeded');
  assert.equal(x.script.seen.length, 1, 'the model hears it, with all that holds there');
  assert.equal(x.rows("SELECT slug FROM automations WHERE substr(slug, 1, 2) = 'r-'").length, 0);
});

test('reminders.said: the line of an older change takes back no newer one', async (t) => {
  const { x, app, thread } = await start(t);
  await x.ask(thread, 'Remind me in 2 hours to call the dentist');
  await x.ask(thread, 'an hour later');
  const older = last(x);
  await x.ask(thread, 'an hour later');
  const now = (await app.upcoming())[0]?.at;
  await assert.rejects(x.phone.answer(older.id, { action: 'undo' }), /conflict/);
  assert.equal((await app.upcoming())[0]?.at, now);
});

test('reminders.dayparts: "morning means 7 for me" holds from then on, and Undo puts it back', async (t) => {
  const { x, app, thread } = await start(t);
  await x.ask(thread, 'Morning means 7 for me');
  assert.match(last(x).text, /^From now on “morning” means 07:00\./);
  await x.ask(thread, 'Remind me every morning to take a walk');
  const local = (await app.upcoming())[0]?.local ?? assert.fail();
  assert.match(JSON.stringify(local), /07:00/);
  const card = notices(x).find((n) => n.code === 'daypart_changed') ?? assert.fail();
  await x.phone.answer(card.id, { action: 'undo' });
  const [row] = x.host.store.ownerState({ key: 'dayparts' });
  assert.equal(partsOf(row?.value).times.morning, '08:00');

  const lines = async () =>
    ((await x.phone.call('GET', '/memory/search?space=work'))['lines'] ?? []) as unknown as KnownLine[];
  assert.deepEqual(await lines(), [], 'the hours of the table are nothing to know');
  const set = await x.phone.change('POST', '/reminders/dayparts', { part: 'evening', time: '20:30' });
  assert.deepEqual(set, { part: 'evening', time: '20:30' });
  const [known] = await lines();
  assert.equal(known?.text, '“evening” means 20:30 for you.');
  await x.phone.change('POST', '/reminders/dayparts', known?.undo.body ?? {});
  assert.deepEqual(await lines(), []);
  await assert.rejects(
    x.phone.change('POST', '/reminders/dayparts', { part: 'evening', time: '25:00' }),
    /invalid_argument/,
  );
  assert.equal(x.script.seen.length, 0);
});

test('reminders.said_killed: a daemon that dies as it answers makes the reminder once', async (t) => {
  for (const point of ['before_terminal_commit', 'after_terminal_commit'])
    await t.test(point, async (t) => {
      const { x, app, thread } = await start(t);
      x.phone.drop();
      const first = await x.asProcess({ XINU_FAULT: `${point}:1` });
      // The connection may end before the answer has come.
      await x.phone.send(thread, 'Remind me in 2 hours to water the plants').catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
      const second = await x.asProcess();
      const end = performance.now() + 60_000;
      while ((await app.upcoming()).length === 0) {
        assert.ok(performance.now() < end, second.lines().slice(-6).join('\n'));
        await x.phone.sync();
      }
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(x.rows("SELECT slug FROM automations WHERE substr(slug, 1, 2) = 'r-'").length, 1);
      assert.equal(notices(x).filter((n) => n.code === 'reminder_made').length, 1);
      assert.equal(x.script.seen.length, 0);
    });
});
