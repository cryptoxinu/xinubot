import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { Board } from '../../src/bots/delegation/board.ts';
import { purgeOwn } from '../../src/store/purge.ts';
import { type DelegationTest, delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { signed, soon } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { DEVICE, typed } from '../support/temp-store.ts';

const MINUTE = 60_000;
const post = (text: string) => calls({ name: 'board', args: { op: 'write', text } });
const fails: Turn = { events: [{ error: { code: 'invalid_argument' } }] };
const ask = (prompt: string) => calls({ name: 'ask_owner', args: { op: 'ask', prompt } });

async function lab(t: TestContext): Promise<DelegationTest> {
  const x = await delegationLab(t);
  x.tx((tx) => {
    for (const bot of ['primary', 'research'])
      signed(tx, {
        ...{ kind: 'bot_permission', key: `${bot}.tools.allow`, value: ['board'], at: x.clock.now() },
      });
  });
  return x;
}
/** A task is with research, and its run is at work or waits. */
async function given(x: DelegationTest, state: string): Promise<{ thread: string; run: string; at: string }> {
  x.plays('primary', handoff('research', { title: 'It', body: 'Do it.' }), says('Given.'));
  const thread = x.chat();
  await x.talk(thread, 'Give it to research.');
  await soon(x, `the task is ${state}`, () => x.runs("link = 'handoff'")[0]?.state === state);
  const [run] = x.runs("link = 'handoff'");
  assert.ok(run);
  return { thread, run: run.id, at: run.threadId };
}
const last = (x: DelegationTest, thread: string): string | undefined => x.messages(thread).at(-1)?.text;
const waits = (x: DelegationTest) => x.cards('notice').filter((c) => c.body['code'] === 'word_waits');

test('task.word_waits: a task that fails while a word of the owner waits is ended, answers them and is tried again', async (t) => {
  const x = await lab(t);
  x.plays('research/task', slowly(MINUTE, fails));
  const { run, at, thread } = await given(x, 'running');
  x.playsWhen('research', 'How far are you?', says('Half way.'));
  x.plays('research/task', says('Done at last.'));
  await soon(x, 'it thinks', () => x.requests('research/task').length === 1);
  const id = x.say(at, 'How far are you?');
  await x.wait(16 * MINUTE);
  await x.quiet();
  assert.equal(x.run(run).state, 'failed');
  assert.ok(x.run(id).state !== 'queued');
  const texts = x
    .messages(at)
    .filter((m) => m.role === 'bot')
    .map((m) => m.text);
  assert.ok(texts.includes('Done at last.'), texts.join(' | '));
  assert.equal(x.tasks()[0]?.state, 'done');
  assert.equal(x.runs("link = 'report'").length, 1);
  assert.ok(!x.f.lines.join('\n').includes('engine.finish'));
  assert.ok(x.messages(thread).length > 2);
});

/** A message of the owner is all that the task has, and its first try fails while they ask how far it is. */
async function forwarded(
  x: DelegationTest,
  { from = DEVICE, ...more }: { from?: string; body?: string } = {},
): Promise<{ thread: string; at: string; message: string }> {
  x.plays('primary', handoff('research', { forwardMessageId: 'last', ...more }), says('Given.'));
  x.plays('research/task', slowly(MINUTE, fails));
  const thread = x.chat();
  x.tx((tx) =>
    tx.acceptOwnerMessage({
      ...{ deviceId: from, clientOpId: 'forwarded', threadId: thread },
      blocks: typed('Tell Research this: water the plants.'),
    }),
  );
  x.e.notify(thread);
  await soon(x, 'it thinks', () => x.requests('research/task').length === 1);
  const [task] = x.tasks();
  return { thread, at: task?.threadId ?? '', message: task?.body.forwardedMessageId ?? '' };
}
const tries = (x: DelegationTest): number => x.runs("link = 'handoff'").length;

for (const isKilled of [false, true])
  test(`task.forwarded: a message alone is a task too, and is tried again ${isKilled ? 'after a restart' : 'behind the word of the owner'}`, async (t) => {
    const x = await lab(t);
    const { at } = await forwarded(x);
    x.playsWhen('research/task', 'How far are you?', slowly(10 * MINUTE, says('Half way.')));
    x.always('research/task', () => says('Watered.'));
    x.say(at, 'How far are you?');
    await x.wait(2 * MINUTE);
    assert.deepEqual([x.tasks()[0]?.state, tries(x)], ['open', 1], 'the answer goes first');
    if (isKilled) {
      // The answer was the last thing that the daemon wrote down.
      x.tx((tx) =>
        tx
          .prepare("UPDATE runs SET state = 'succeeded', ended_at = ? WHERE thread_id = ? AND link IS NULL")
          .run([x.clock.now(), at]),
      );
      await x.crash();
    }
    await x.wait(16 * MINUTE);
    await x.quiet();
    assert.deepEqual([x.tasks()[0]?.state, tries(x)], ['done', 2]);
    assert.match(x.requests('research/task').at(-1) ?? '', /water the plants/);
    assert.equal(x.runs("link = 'report'").length, 1);
  });

test('task.forwarded: when the message was purged, nobody tries it and the owner reads that it is over', async (t) => {
  const x = await lab(t);
  const { thread, at, message } = await forwarded(x);
  x.playsWhen('research/task', 'How far are you?', slowly(10 * MINUTE, says('Half way.')));
  x.say(at, 'How far are you?');
  await x.wait(2 * MINUTE);
  x.tx((tx) => {
    purgeOwn(tx, 'messages', [message], 'tmb_none');
  });
  await x.wait(16 * MINUTE);
  await x.quiet();
  await x.crash();
  await x.quiet();
  assert.deepEqual([x.tasks()[0]?.state, tries(x)], ['cancelled', 1]);
  assert.equal(
    last(x, thread),
    '"Forwarded message", given to Research, has ended: what it was about is not there any more.',
  );
});

test('task.forwarded: after "This was not me" the next try is given nothing of what that device wrote', async (t) => {
  const x = await lab(t);
  const other = 'dev_01JZ0000000000000000000009';
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO devices (id, name, kind, host_installed, state, sign_pub, sign_key_id, namespaces, capabilities,
           last_seen_at, created_at)
         VALUES (?, 'Other', 'mac', 0, 'enrolled', 'other', 'other', '[]', '[]', 0, 0)`,
      )
      .run([other]),
  );
  const { at } = await forwarded(x, { from: other, body: 'Take the green can.' });
  assert.match(x.requests('research/task')[0] ?? '', /water the plants/);
  x.playsWhen('research/task', 'How far are you?', slowly(10 * MINUTE, says('Half way.')));
  x.plays('research/task', says('Watered.'));
  x.say(at, 'How far are you?');
  await x.wait(2 * MINUTE);
  x.tx((tx) =>
    tx
      .prepare(
        `UPDATE devices SET disowned_at = ?, out_run = (SELECT max(rowid) FROM runs),
           out_session = (SELECT max(rowid) FROM sessions) WHERE id = ?`,
      )
      .run([x.clock.now(), other]),
  );
  await x.wait(16 * MINUTE);
  await x.quiet();
  assert.equal(tries(x), 2);
  const read = x.requests('research/task').at(-1) ?? '';
  assert.match(read, /Take the green can\./);
  assert.doesNotMatch(read, /water the plants|the owner wrote what follows/);
});

test('task.word_waits: after a crash too, the daemon starts and the word is answered', async (t) => {
  const x = await lab(t);
  x.plays('research/task', slowly(10 * MINUTE, says('Never said.')));
  const { run, at } = await given(x, 'running');
  x.always('research/task', () => says('Done at last.'));
  x.always('research', () => says('Half way.'));
  x.say(at, 'How far are you?');
  // Found at work too often, it is ended at the start, with the word of the owner behind it.
  x.tx((tx) => tx.prepare('UPDATE runs SET recoveries = 3 WHERE id = ?').run([run]));
  await x.crash();
  await x.quiet();
  assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', 'crash_loop']);
  assert.equal(x.tasks()[0]?.state, 'done');
});

test('recovery.one_run: a run whose end throws is set aside, the owner is told in its thread, and the start goes on', async (t) => {
  const x = await lab(t);
  x.plays('research/task', slowly(10 * MINUTE, says('Never said.')));
  const { run, at } = await given(x, 'running');
  const other = x.chat();
  x.plays('primary', slowly(10 * MINUTE, says('Never said.')), says('Here I am.'));
  const goesOn = x.say(other, 'And you?');
  await soon(x, 'it works', () => x.run(goesOn).state === 'running');
  const ended = Object.getOwnPropertyDescriptor(Board.prototype, 'ended')?.value as Board['ended'];
  const broken = t.mock.method(Board.prototype, 'ended', function (this: Board, tx, r) {
    if (r.id === run) throw new Error('on purpose');
    ended.call(this, tx, r);
  } satisfies Board['ended']);
  x.tx((tx) => tx.prepare('UPDATE runs SET recoveries = 3 WHERE id = ?').run([run]));
  await x.crash();
  broken.mock.restore();
  assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', 'broken']);
  const told = x.cards('notice').filter((c) => c.runId === run);
  assert.deepEqual(
    told.map((c) => c.body['code']),
    ['run_broken'],
  );
  await soon(x, 'the other one goes on', () => x.run(goesOn).state === 'succeeded');
  assert.equal(last(x, other), 'Here I am.');
  assert.equal(x.count("SELECT count(*) FROM steps WHERE run_id = ? AND status = 'started'", run), 0);
  x.plays('research', says('I am here.'));
  const next = x.say(at, 'Are you there?');
  await soon(x, 'its thread goes on', () => x.run(next).state === 'succeeded');
});

test('recovery.one_run: at work too, a run whose end throws does not hang and gives its place back', async (t) => {
  const x = await lab(t);
  x.plays('research/task', slowly(MINUTE, says('Done.')));
  const { run } = await given(x, 'running');
  const broken = t.mock.method(Board.prototype, 'ended', () => {
    throw new Error('on purpose');
  });
  await soon(x, 'it has ended', () => x.run(run).state === 'failed');
  broken.mock.restore();
  assert.equal(x.run(run).stateReason, 'broken');
  assert.equal(x.cards('notice').filter((c) => c.body['code'] === 'run_broken').length, 1);
});

for (const kind of ['child', 'task', 'report'] as const)
  test(`waiting.question: a ${kind} that waits for a yes answers a question about it, and the yes still works`, async (t) => {
    const x = await lab(t);
    let run: string;
    let at: string;
    if (kind === 'child') {
      x.plays('primary', spawn('A', ['board']), says('Started.'), says('It is posted.'));
      x.plays('primary/child', post('Hello.'));
      await x.talk(x.chat(), 'Post it.');
      await soon(x, 'it asks', () => x.asks().length === 1);
      const [child] = x.runs("link = 'spawn'");
      assert.ok(child);
      [run, at] = [child.id, child.threadId];
    } else if (kind === 'task') {
      x.plays('research/task', post('Hello.'));
      ({ run, at } = await given(x, 'needs_owner'));
    } else {
      x.plays('research/task', says('It is done.'));
      x.plays(
        'primary',
        handoff('research', { title: 'It', body: 'Do it.' }),
        says('Given.'),
        post('Hello.'),
      );
      at = x.chat();
      await x.talk(at, 'Give it to research and post it.');
      await soon(x, 'it asks', () => x.asks().length === 1);
      run = x.runs("link = 'report'")[0]?.id ?? '';
    }
    const [a] = x.asks();
    assert.ok(a);
    const who = { child: 'primary/child', task: 'research/task', report: 'primary' }[kind];
    x.playsWhen(who, 'Which board is that?', says('The one in the hall.'));
    const id = x.say(at, 'Which board is that?');
    assert.equal(id, run, 'the run that waits reads it');
    await soon(x, 'it is answered', () => last(x, at) === 'The one in the hall.');
    await x.wait(5 * MINUTE);
    assert.deepEqual([x.run(run).state, x.asks().map((k) => k.id)], ['needs_owner', [a.id]]);
    assert.equal(x.outside.board.ran.length, 0);
    x.plays(who, says('Posted.'));
    x.decide(a.id, 'once');
    await x.quiet();
    assert.deepEqual([x.run(run).state, x.action(a.id).state], ['succeeded', 'confirmed']);
    assert.equal(x.outside.board.ran.length, 1);
    assert.equal(x.runs("state = 'failed'").length, 0);
  });

test('waiting.answer: words in the thread answer the question of a task, and its report tells of it', async (t) => {
  const x = await lab(t);
  x.plays('research/task', ask('Red or blue?'));
  const { run, at } = await given(x, 'needs_owner');
  x.playsWhen('research/task', 'Blue please', says('Painted it blue.'));
  assert.equal(x.say(at, 'Blue please'), run);
  await x.quiet();
  assert.equal(x.run(run).state, 'succeeded');
  assert.ok(!x.requests('research/task').at(-1)?.includes('No answer came'));
  const [task] = x.tasks();
  assert.deepEqual([task?.state, task?.body.report?.text], ['done', 'Painted it blue.']);
  assert.equal(x.runs(`thread_id = '${at}'`).length, 1, 'nobody else has to read it');
});

test('waiting.answer: a report that has read the owner may ask and hand on again, and no other may', async (t) => {
  const x = await lab(t);
  x.plays('research/task', says('It is done.'), says('And that too.'));
  x.plays('primary', handoff('research', { title: 'It', body: 'Do it.' }), says('Given.'));
  // By itself it hands nothing on.
  x.plays('primary', handoff('research', { title: 'More', body: 'Go on.' }), post('Hello.'));
  const thread = x.chat();
  await x.talk(thread, 'Give it to research and post it.');
  await soon(x, 'it asks', () => x.asks().length === 1);
  const [report] = x.runs("link = 'report'");
  assert.ok(report);
  assert.equal(x.tasks().length, 1);
  x.playsWhen('primary', 'Give the rest', handoff('research', { title: 'The rest', body: 'Do it.' }));
  x.plays('primary', says('Given too.'));
  assert.equal(x.say(thread, 'Give the rest to research as well.'), report.id);
  await soon(x, 'it is given', () => x.tasks().length === 2);
});

/** The news of a task is being told, with a step under way for that long. */
async function telling(x: DelegationTest, ms: number): Promise<{ thread: string; report: string }> {
  const thread = x.chat();
  x.plays('primary', handoff('research', { title: 'The market', body: 'Look at it.' }), says('Given.'));
  x.plays('research/task', slowly(1_000, says('Two makers.')));
  await x.talk(thread, 'Give it to research.');
  x.plays('primary', slowly(ms, says('Research has looked at it.')));
  await soon(x, 'the report is told', () => x.requests('primary').length === 3);
  const [report] = x.runs("link = 'report' AND state = 'running'");
  assert.ok(report);
  return { thread, report: report.id };
}

test('word.waits: the thread shows that a word waits and for what, until it is answered', async (t) => {
  const x = await lab(t);
  const { thread, report } = await telling(x, 2 * MINUTE);
  x.playsWhen('primary', 'What time is it?', says('It is noon.'));
  const id = x.say(thread, 'What time is it?');
  assert.notEqual(id, report);
  await x.wait(1_000);
  const [card, ...more] = waits(x);
  assert.equal(more.length, 0);
  assert.deepEqual([card?.state, card?.body['actions'], card?.runId], ['open', ['answer_now'], report]);
  assert.match(JSON.stringify(card?.body['text']), /^"Your message waits .*\\"The market\\"/);
  x.say(thread, 'And the date?');
  await x.wait(1_000);
  assert.equal(waits(x).length, 1, 'one for all that waits');
  await x.quiet();
  assert.equal(x.run(id).state, 'succeeded');
  assert.equal(waits(x)[0]?.state, 'resolved');
});

test('word.waits: "Answer now" ends the news, and what it was about is not lost', async (t) => {
  const x = await lab(t);
  const { thread, report } = await telling(x, 10 * MINUTE);
  x.playsWhen('primary', 'What time is it?', says('It is noon. And research found two makers.'));
  const from = x.clock.now();
  const id = x.say(thread, 'What time is it?');
  await x.wait(1_000);
  x.press('word_waits', 'answer_now');
  await soon(x, 'it is answered', () => x.run(id).state === 'succeeded');
  assert.ok(x.clock.now() - from < MINUTE, String(x.clock.now() - from));
  assert.deepEqual([x.run(report).state, x.run(report).stateReason], ['cancelled', 'answer_now']);
  const read = x.requests('primary').at(-1) ?? '';
  assert.match(read, /Two makers\./);
  assert.ok(!read.includes('the owner stopped the work before this message'));
  assert.equal(x.tasks()[0]?.state, 'done');
});

test('word.waits: "Answer now" lets the act that is under way come to its end first', async (t) => {
  const x = await lab(t);
  let release: () => void = () => undefined;
  const run = x.outside.page.run.bind(x.outside.page);
  x.outside.page.run = async (...a) => {
    await new Promise<void>((resolve) => (release = resolve));
    return run(...a);
  };
  const thread = x.chat();
  x.plays('primary', handoff('research', { title: 'The market', body: 'Look at it.' }), says('Given.'));
  x.plays('research/task', says('Two makers.'));
  x.plays('primary', calls({ name: 'page', args: { op: 'read' } }), says('Never said.'));
  await x.talk(thread, 'Give it to research.');
  const acting = (): boolean =>
    x.count("SELECT count(*) FROM steps WHERE tool = 'page' AND status = 'started'") === 1;
  await soon(x, 'it reads a page', acting);
  const [report] = x.runs("link = 'report'");
  x.playsWhen('primary', 'What time is it?', says('It is noon.'));
  const id = x.say(thread, 'What time is it?');
  await x.wait(1_000);
  x.press('word_waits', 'answer_now');
  await x.wait(10_000);
  assert.ok(acting(), 'nothing breaks it off');
  release();
  await soon(x, 'it is answered', () => x.run(id).state === 'succeeded');
  assert.deepEqual(
    [
      x.run(report?.id ?? '').stateReason,
      x.count("SELECT count(*) FROM steps WHERE tool = 'page' AND status = 'done'"),
    ],
    ['answer_now', 1],
  );
});

test('word.waits: a crash behind "Answer now" does not lose it', async (t) => {
  const x = await lab(t);
  const { thread, report } = await telling(x, 10 * MINUTE);
  x.always('primary', () => says('It is noon.'));
  const id = x.say(thread, 'What time is it?');
  await x.wait(1_000);
  x.e.queue.close();
  x.press('word_waits', 'answer_now');
  await x.crash();
  await x.quiet();
  assert.equal(x.run(report).stateReason, 'answer_now');
  assert.equal(x.run(id).state, 'succeeded');
});

for (const state of ['cancelled', 'done'] as const)
  test(`task.left: "leave it, I did it myself" ends a task that was to be tried again (${state})`, async (t) => {
    const x = await lab(t);
    x.plays('research/task', slowly(MINUTE, fails));
    const { run, at, thread } = await given(x, 'running');
    const taskId = x.tasks()[0]?.id ?? '';
    x.playsWhen(
      'research/task',
      'Leave it',
      calls({ name: 'task', args: { op: 'update', taskId, state } }),
      says('Good, it is off my list.'),
    );
    x.always('research/task', () => says('A second time.'));
    await soon(x, 'it thinks', () => x.requests('research/task').length === 1);
    x.say(at, 'Leave it, I did it myself.');
    await x.wait(16 * MINUTE);
    await x.quiet();
    assert.equal(x.run(run).state, 'failed');
    const [heard] = x.runs(`thread_id = '${at}' AND link IS NULL`);
    const [ended] = await x.results(heard?.id ?? '');
    assert.deepEqual([ended?.error, ended?.facts['state']], [false, state]);
    await x.wait(31 * MINUTE);
    await x.quiet();
    await x.crash();
    await x.quiet();
    assert.equal(x.tasks()[0]?.state, state);
    assert.equal(x.runs("link = 'handoff'").length, 1, 'it is not tried again');
    assert.equal(last(x, at), 'Good, it is off my list.');
    assert.equal(
      last(x, thread),
      `"It", given to Research, ${state === 'done' ? 'is done' : 'has ended: cancelled'}.`,
    );
  });

test('waiting.question: a word about something else closes the question, and the bot is told to ask again', async (t) => {
  const x = await lab(t);
  x.plays('primary', ask('Red or blue?'), says('An hour.'));
  const thread = x.chat();
  const run = await x.talk(thread, 'Paint the door.');
  x.say(thread, 'How long will it take?');
  await x.quiet();
  const [asked] = await x.results(run, 'ask_owner');
  assert.equal(asked?.facts['status'], 'cancelled');
  assert.match(
    JSON.stringify(asked.facts['note']),
    /answer it first and then ask again if you still need to know/,
  );
});

for (const mode of ['same', 'different', 'one stops'])
  test(`waiting.helpers: two helpers of one order ask the owner — ${mode}`, async (t) => {
    const x = await delegationLab(t);
    const part = (title: string) => ({
      name: 'spawn_task',
      args: { op: 'spawn', title, instructions: 'Paint the ' + title, tools: ['ask_owner'] },
    });
    x.plays('primary', calls(part('door'), part('gate')), says('Started.'), says('Done.'), says('Done.'));
    x.plays(
      'primary/child',
      ask('Which colour?'),
      ask(mode === 'different' ? 'Which finish?' : 'Which colour?'),
      says('Painted.'),
      says('Painted.'),
    );
    await x.talk(x.chat(), 'Paint both.');
    await x.quiet();
    const helpers = x.runs("link = 'spawn'");
    assert.equal(helpers.length, 2);
    assert.deepEqual(
      helpers.map((h) => h.needs),
      ['question', 'question'],
    );
    const open = () =>
      x.store.readTx((r) =>
        r
          .prepare(
            "SELECT id, run_id, body ->> 'prompt' AS prompt FROM cards WHERE kind = 'question' AND state = 'open'",
          )
          .all(),
      );
    assert.equal(open().length, mode === 'different' ? 2 : 1);
    const stopped = mode === 'one stops' ? String(open()[0]?.['run_id']) : null;
    if (stopped !== null) {
      x.e.cancel(stopped, 'owner');
      assert.equal(open().length, 1, 'the other helper still waits');
    }
    for (const c of open()) {
      const prompt = String(c['prompt']);
      x.tx((tx) =>
        tx.updateCard(String(c['id']), {
          state: 'resolved',
          resolvedBy: DEVICE,
          body: { prompt, allowFreeText: true, answer: prompt === 'Which colour?' ? 'Blue' : 'Gloss' },
        }),
      );
    }
    await x.quiet();
    const heard = [];
    for (const h of helpers) {
      if (h.id === stopped) continue;
      assert.equal(x.run(h.id).state, 'succeeded');
      const [answer] = await x.results(h.id, 'ask_owner');
      heard.push(answer?.facts['text']);
    }
    assert.deepEqual(
      heard.sort(),
      mode === 'different' ? ['Blue', 'Gloss'] : stopped === null ? ['Blue', 'Blue'] : ['Blue'],
    );
  });
