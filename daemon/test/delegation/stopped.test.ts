import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { wasStopped } from '../../src/engine/links.ts';
import type { Run } from '../../src/engine/types.ts';
import {
  type DelegationTest,
  consult,
  delegationLab,
  handoff,
  slowly,
  spawn,
} from '../support/delegation-lab.ts';
import { signed, soon } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const send = calls({ name: 'chatter', args: { op: 'send', text: 'Friday works.' } });

/** Both bots may write to Sam, and what is sent to them never comes back with an answer. */
async function hanging(t: TestContext): Promise<DelegationTest> {
  const x = await delegationLab(t);
  x.tx((tx) => {
    const at = x.clock.now();
    x.port('contactsSent').record(tx, x.account, 'sam@known.example', at, 'owner');
    for (const bot of ['primary', 'research'])
      signed(tx, { kind: 'bot_permission', key: `${bot}.tools.allow`, value: ['chatter'], at });
  });
  x.outside.chatter.run = () => new Promise(() => undefined);
  return x;
}
/** The owner allows the one send that waits, and it is under way when this returns. */
async function sending(x: DelegationTest): Promise<void> {
  await soon(x, 'it asks', () => x.asks().length === 1);
  const [a] = x.asks();
  x.decide(a?.id ?? '', 'once');
  await soon(x, 'it is under way', () => x.action(a?.id ?? '').state === 'dispatched', 20);
}
const over = (x: DelegationTest, id: string) => (): boolean =>
  !['queued', 'running', 'needs_owner'].includes(x.run(id).state);
const botWords = (x: DelegationTest, thread: string): number =>
  x.messages(thread).filter((m) => m.role === 'bot').length;
const doubt = (run: Run): unknown[] => [run.state, run.stateReason];

test('stop.in_doubt: a run that is stopped while it sends tells nobody of the part that had ended before', async (t) => {
  const x = await hanging(t);
  x.plays('primary', spawn('A', ['memory']), send, says('Never said.'));
  x.plays('primary/child', says('A is ready.'));
  const thread = x.chat();
  const root = x.say(thread, 'Split it, and tell Sam.');
  await soon(x, 'the part has ended', () => x.runs("link = 'spawn'")[0]?.state === 'succeeded');
  await sending(x);
  const asked = x.requests('primary').length;
  x.e.cancel(root, 'dev_1');
  await soon(x, 'it has ended', over(x, root));
  await x.wait(MINUTE);
  await x.quiet();
  assert.deepEqual(doubt(x.run(root)), ['outcome_unknown', 'dev_1']);
  assert.equal(x.runs("link = 'result'").length, 0);
  assert.deepEqual([x.requests('primary').length, botWords(x, thread)], [asked, 0]);
});

for (const [name, by] of [
  ['by the owner', 'dev_1'],
  ['by a pause', 'pause'],
] as const)
  test(`stop.in_doubt: a task that is stopped ${name} while it sends wakes nobody in the talk that gave it`, async (t) => {
    const x = await hanging(t);
    x.plays('primary', handoff('research', { title: 'It', body: 'Tell Sam.' }), says('Given.'));
    x.plays('research/task', send, says('Never said.'));
    const thread = x.chat();
    await x.talk(thread, 'Give it to research.');
    await sending(x);
    const [run] = x.runs("link = 'handoff'");
    assert.ok(run);
    if (by === 'pause') {
      const paused = x.e.pause('dev_1');
      await soon(x, 'it has ended', over(x, run.id));
      await paused;
      await x.e.resume('dev_1');
    } else {
      x.e.cancel(run.id, by);
      await soon(x, 'it has ended', over(x, run.id));
    }
    await x.wait(MINUTE);
    await x.quiet();
    assert.deepEqual(doubt(x.run(run.id)), ['outcome_unknown', by]);
    assert.deepEqual([x.runs("link = 'report'").length, x.requests('primary').length], [0, 2]);
    const [task] = x.tasks();
    assert.deepEqual([task?.state, task?.body.report?.state], ['cancelled', 'outcome_unknown']);
    assert.deepEqual(
      x
        .messages(thread)
        .slice(-1)
        .map((m) => [m.role, m.text]),
      [['system', '"It", given to Research, has ended: outcome unknown.']],
    );
  });

test('pause.of_an_update: a part that waits for the owner lives through it, and a bot at work goes on after it', async (t) => {
  const x = await delegationLab(t);
  x.tx((tx) => {
    const at = x.clock.now();
    signed(tx, { kind: 'bot_permission', key: 'primary.tools.allow', value: ['board'], at });
  });
  const updated = async (): Promise<void> => {
    const paused = x.e.pause('update');
    await x.wait(2000);
    await paused;
    await x.e.resume('update');
  };

  // The one above it has ended, and its card is still open.
  x.plays('primary', spawn('A', ['board']), says('Started.'), says('It is written.'));
  x.plays('primary/child', calls({ name: 'board', args: { op: 'write', text: 'x' } }), says('Written.'));
  const thread = x.chat();
  await x.talk(thread, 'Split it.');
  await soon(x, 'it asks', () => x.asks().length === 1);
  const [child] = x.runs("link = 'spawn'");
  assert.ok(child);
  await soon(x, 'it waits', () => x.run(child.id).state === 'needs_owner');
  await updated();
  assert.equal(x.run(child.id).state, 'needs_owner');
  x.decide(x.asks()[0]?.id ?? '', 'once');
  await soon(x, 'it goes on', () => x.run(child.id).state === 'succeeded');
  await x.quiet();
  assert.equal(x.messages(thread).at(-1)?.text, 'It is written.');

  // The other bot is at work. It is parked, goes on, and the one that waits for it hears its answer.
  x.plays('primary', consult('research', 'Slow?'), says('Research has answered.'));
  x.plays('research/consult', slowly(MINUTE, says('Here it is.')));
  const other = x.chat();
  const asker = x.say(other, 'Ask research.');
  await soon(x, 'it waits', () => x.run(asker).state === 'needs_owner');
  await soon(x, 'the other one works', () => x.runs("link = 'consult'")[0]?.state === 'running');
  await updated();
  await soon(x, 'it goes on', () => x.run(asker).state === 'succeeded');
  assert.equal(x.runs("link = 'consult'")[0]?.state, 'succeeded');
  assert.equal(x.messages(other).at(-1)?.text, 'Research has answered.');
});

test('stop.all_of_a_thread: "stop" ends every piece of work that the chat has left, and names the tasks that go on', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  const elsewhere = x.chat();
  const long = (): void => {
    x.plays('primary/child', slowly(10 * MINUTE, says('Late.')));
  };
  for (const [where, title] of [
    [thread, 'A'],
    [thread, 'B'],
    [elsewhere, 'C'],
  ] as const) {
    x.plays('primary', spawn(title, ['memory']), says('Started.'));
    long();
    await x.talk(where, `Do ${title}.`);
  }
  x.plays('primary', handoff('research', { title: 'The market', body: 'Look at it.' }), says('Given.'));
  x.plays('research/task', slowly(5 * MINUTE, says('Two makers.')));
  await x.talk(thread, 'And give the market to research.');
  await soon(x, 'all work', () => x.runs("state = 'running' AND link IS NOT NULL").length === 3);
  const [a, b, c] = x.runs("link = 'spawn'");
  assert.ok(a && b && c);
  // The three places of others are taken, so the third part may still wait for one.
  x.say(thread, 'stop');
  await soon(x, 'both have ended', () => over(x, a.id)() && over(x, b.id)(), 20);
  assert.deepEqual([x.run(a.id).state, x.run(b.id).state], ['cancelled', 'cancelled']);
  assert.ok(!over(x, c.id)(), 'another chat is not meant');
  assert.equal(x.runs("link = 'handoff'")[0]?.state, 'running');
  const lines = x.messages(thread).filter((m) => m.role === 'system');
  assert.deepEqual(
    lines.map((m) => m.text),
    ['Stopped. This goes on: "The market" with Research. Say so if it is to end too.'],
  );
  assert.equal(x.runs("link = 'result'").length, 0);
});

test('stop.all_of_a_thread: a crash behind the word of the owner brings nothing back', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  for (const title of ['A', 'B']) {
    x.plays('primary', spawn(title, ['memory']), says('Started.'));
    x.plays('primary/child', slowly(10 * MINUTE, says('Late.')));
    await x.talk(thread, `Do ${title}.`);
  }
  await soon(x, 'both work', () => x.runs("state = 'running' AND link = 'spawn'").length === 2);
  // The word is stored, and the daemon dies before anything is stopped.
  const cancel = x.e.cancel.bind(x.e);
  x.e.cancel = () => undefined;
  x.say(thread, 'stop');
  x.e.cancel = cancel;
  await x.crash();
  await x.quiet();
  assert.deepEqual(
    x.runs("link = 'spawn'").map((r) => r.state),
    ['cancelled', 'cancelled'],
  );
  assert.equal(x.runs("link = 'result'").length, 0);
});

/** A chat that begins one long part after the other, under a clock that can be put back. */
async function parts(t: TestContext) {
  const x = await delegationLab(t);
  // The prices of the models hold from the start of the test, so the clock is never put back behind it.
  x.clock.set(3 * HOUR);
  const thread = x.chat();
  const begin = async (title: string): Promise<Run> => {
    x.plays('primary', spawn(title, ['memory']), says('Started.'));
    x.plays('primary/child', slowly(10 * HOUR, says('Late.')));
    await x.talk(thread, `Do ${title}.`);
    await soon(x, `${title} works`, () => x.runs("link = 'spawn'").at(-1)?.state === 'running');
    const run = x.runs("link = 'spawn'").at(-1);
    assert.ok(run);
    return run;
  };
  return { x, thread, begin };
}

test('stop.all_of_a_thread: "stop" ends all that began before it, also when the clock was put back since', async (t) => {
  const { x, thread, begin } = await parts(t);
  const [a, b] = [await begin('A'), await begin('B')];
  x.clock.set(-HOUR);
  x.say(thread, 'stop');
  await soon(x, 'the word is done', over(x, b.id), 20);
  await x.wait(5000);
  assert.deepEqual([x.run(a.id).state, x.run(b.id).state], ['cancelled', 'cancelled']);
});

test('stop.all_of_a_thread: a start does not end what began after the word, also when the clock was put back since', async (t) => {
  const { x, thread, begin } = await parts(t);
  const a = await begin('A');
  x.say(thread, 'stop');
  await soon(x, 'the word is done', over(x, a.id), 20);
  x.clock.set(-HOUR);
  const b = await begin('B');
  assert.notEqual(b.id, a.id);
  x.plays('primary/child', slowly(10 * HOUR, says('Late.')));
  await x.crash();
  await x.wait(5000);
  assert.deepEqual([x.run(a.id).state, x.run(b.id).state], ['cancelled', 'running']);
});

test('spawn.same_thread: "stop that" later reaches what the same bot began in the same chat, and nothing else', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  x.plays('primary', spawn('The market', ['memory']), says('Started.'));
  x.plays('primary/child', slowly(10 * MINUTE, says('Late.')));
  await x.talk(thread, 'Look into the market.');
  x.plays('primary', handoff('research', { title: 'The prices', body: 'Look.' }), says('Given.'));
  x.plays('research/task', slowly(10 * MINUTE, says('Late.')));
  await x.talk(thread, 'Give the prices to research.');
  const child = x.runs("link = 'spawn'")[0]?.id ?? '';
  const task = x.tasks()[0]?.id ?? '';
  const of = (op: string, more = {}) =>
    calls({ name: 'spawn_task', args: { op, childRunId: child, ...more } });
  const ends = calls({ name: 'task', args: { op: 'update', taskId: task, state: 'cancelled' } });
  const tries = async (turn: ReturnType<typeof of>, where: string): Promise<string> => {
    x.plays('primary', turn, says('So.'));
    return (await x.results(await x.talk(where, 'Do so.'))).at(-1)?.text ?? '';
  };
  const other = x.chat();
  for (const turn of [of('check'), of('stop'), of('message', { text: 'More.' })])
    assert.match(await tries(turn, other), /^not_found: /);
  assert.match(await tries(ends, other), /^conflict: .*in another chat/);
  assert.equal(x.run(child).state, 'running');
  assert.equal(x.tasks()[0]?.state, 'claimed');

  assert.match(await tries(of('check'), thread), /"state":"running"/);
  assert.match(await tries(of('message', { text: 'Only the red ones.' }), thread), /"delivered":true/);
  assert.match(await tries(of('stop'), thread), /"state":"cancelled"/);
  assert.match(await tries(ends, thread), /"state":"cancelled"/);
  await soon(
    x,
    'both have ended',
    () => over(x, child)() && over(x, x.runs("link = 'handoff'")[0]?.id ?? '')(),
  );
  await x.quiet();
  assert.equal(x.runs("link IN ('result', 'report')").length, 0, 'it knows');
});

for (const news of ['result', 'report'] as const)
  test(`stop.waiting_news: "stop" also ends the news that waits behind the run at work (${news})`, async (t) => {
    const x = await delegationLab(t);
    const thread = x.chat();
    const work =
      news === 'result' ? spawn('A', ['memory']) : handoff('research', { title: 'A', body: 'Do it.' });
    x.plays('primary', work, says('Started.'));
    x.plays(news === 'result' ? 'primary/child' : 'research/task', slowly(MINUTE, says('A is ready.')));
    await x.talk(thread, 'Do A.');
    const word = x.say(thread, 'And think about B.');
    x.playsWhen('primary', 'think about B', slowly(10 * MINUTE, says('Never said.')));
    await soon(x, 'the news waits', () => x.runs(`link = '${news}' AND state = 'queued'`).length === 1);
    const asked = x.requests('primary').length;
    x.say(thread, 'stop');
    await soon(x, 'it has ended', over(x, word));
    await x.wait(MINUTE);
    await x.quiet();
    const [waiting] = x.runs(`link = '${news}'`);
    assert.equal(waiting?.state, 'cancelled');
    assert.equal(x.requests('primary').length, asked, 'no model is asked');
    assert.equal(botWords(x, thread), 1);
  });

test('stop.waiting_news: "stop" ends the news that came before it, also when the clock was put back since', async (t) => {
  const x = await delegationLab(t);
  // The prices of the models hold from the start of the test, so the clock is never put back behind it.
  x.clock.set(3 * HOUR);
  const thread = x.chat();
  x.plays('primary', spawn('A', ['memory']), says('Started.'));
  x.plays('primary/child', slowly(MINUTE, says('A is ready.')));
  await x.talk(thread, 'Do A.');
  x.playsWhen('primary', 'think about B', slowly(10 * MINUTE, says('Never said.')));
  const word = x.say(thread, 'And think about B.');
  await soon(x, 'the news waits', () => x.runs("link = 'result' AND state = 'queued'").length === 1);
  const asked = x.requests('primary').length;
  x.clock.set(-HOUR);
  x.say(thread, 'stop');
  await soon(x, 'it has ended', over(x, word));
  await x.wait(5000);
  assert.deepEqual(
    x.runs("link = 'result'").map((r) => r.state),
    ['cancelled'],
  );
  assert.equal(x.requests('primary').length, asked, 'no model is asked');
});

test('stop.waiting_news: a start does not end the news that came after the word, also when the clock was put back since', async (t) => {
  const x = await delegationLab(t);
  x.clock.set(3 * HOUR);
  const thread = x.chat();
  x.plays('primary', handoff('research', { title: 'The market', body: 'Look.' }), says('Given.'));
  // It ends while the page still hangs, which is given up after a minute.
  x.plays('research/task', slowly(MINUTE / 2, says('Two makers.')));
  await x.talk(thread, 'Give it to research.');
  x.outside.page.run = () => new Promise(() => undefined);
  x.plays('primary', calls({ name: 'page', args: { op: 'read' } }));
  const id = x.say(thread, 'Read the page.');
  await soon(
    x,
    'it reads',
    () => x.count("SELECT count(*) FROM steps WHERE tool = 'page' AND status = 'started'") === 1,
  );
  // The word is stored, and the daemon dies before anything is stopped, but not before the task has ended.
  const cancel = x.e.cancel.bind(x.e);
  x.e.cancel = () => undefined;
  x.say(thread, 'stop');
  x.e.cancel = cancel;
  x.clock.set(-HOUR);
  await soon(x, 'the news waits', () => x.runs("link = 'report' AND state = 'queued'").length === 1);
  x.plays('primary', says('There are two makers.'));
  await x.crash();
  await x.quiet();
  assert.equal(x.run(id).state, 'cancelled');
  assert.deepEqual(
    x.runs("link = 'report'").map((r) => r.state),
    ['succeeded'],
  );
});

test('stop.told_once: a crash within the stop does not say a second time what goes on', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  x.plays('primary', handoff('research', { title: 'The market', body: 'Look.' }), says('Given.'));
  x.plays('research/task', slowly(10 * MINUTE, says('Late.')));
  await x.talk(thread, 'Give it to research.');
  x.outside.page.run = () => new Promise(() => undefined);
  x.plays('primary', calls({ name: 'page', args: { op: 'read' } }));
  const id = x.say(thread, 'Read the page.');
  const reads = "SELECT count(*) FROM steps WHERE tool = 'page' AND status = 'started'";
  await soon(x, 'it reads', () => x.count(reads) === 1);
  x.say(thread, 'stop');
  assert.equal(x.run(id).state, 'running', 'its step may still end');
  await x.crash();
  await x.wait(MINUTE);
  assert.equal(x.run(id).state, 'cancelled');
  const lines = x.messages(thread).filter((m) => m.role === 'system');
  assert.equal(lines.filter((m) => m.text.startsWith('Stopped. This goes on:')).length, 1);
});

test('stop.reasons: whatever takes the right or the place of a run counts as a stop when an effect is in doubt', () => {
  const doubtful = (reason: string | null): boolean => wasStopped({ state: 'outcome_unknown', reason });
  for (const reason of ['purge', 'archived', 'left_space', 'bot_invalid', 'bot_removed', 'pause', 'dev_1'])
    assert.ok(doubtful(reason), reason);
  for (const reason of [null, 'timeout', 'deadline', 'answer_now', 'crash_loop', 'steps'])
    assert.ok(!doubtful(reason), String(reason));
  assert.ok(
    !wasStopped({ state: 'cancelled', reason: 'answer_now' }),
    'the owner wants the news all the same',
  );
});
