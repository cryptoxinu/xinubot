import assert from 'node:assert/strict';
import { test } from 'node:test';
import { consult, delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { signed, soon } from '../support/engine-start.ts';
import { calls, says } from '../support/loop-lab.ts';

const MINUTE = 60_000;

test('places.consult: while three tasks are at work, a bot that the talk waits for is still asked', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], third: ['work'] } });
  for (const n of [1, 2, 3]) x.plays('primary', handoff('research', { title: `Task ${n}`, body: 'Do it.' }));
  x.plays('primary', says('Given.'));
  for (let n = 0; n < 3; n++) x.plays('research/task', slowly(10 * MINUTE, says('Late.')));
  await x.talk(x.chat(), 'Give all three to research.');
  await soon(x, 'three are at work', () => x.runs("link = 'handoff' AND state = 'running'").length === 3);

  x.plays('primary', consult('third', 'Which colour is it?'), says('It is red.'));
  // It gives its place back while it waits for nothing: the next step of it needs one again.
  x.plays('third/consult', calls({ name: 'memory', args: { op: 'search', query: 'colour' } }), says('Red.'));
  const from = x.clock.now();
  const id = x.say(x.chat(), 'Ask the third one for the colour.');
  await soon(x, 'it is answered', () => x.run(id).state === 'succeeded');
  assert.ok(x.clock.now() - from < MINUTE, String(x.clock.now() - from));
  assert.equal((await x.results(id))[0]?.facts['state'], 'succeeded');
  // What nobody waits for takes no fourth place.
  x.plays('primary', handoff('research', { title: 'Task 4', body: 'Do it.' }), says('Given.'));
  await x.talk(x.chat(), 'One more.');
  assert.equal(x.runs("link = 'handoff' AND state = 'queued'").length, 1);
});

test('owner.next_run: what the owner writes while a report is told is answered by a run of their own', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  x.plays('primary', handoff('research', { title: 'It', body: 'Do it.' }), says('Given.'));
  x.plays('research/task', slowly(1_000, says('It is done.')));
  await x.talk(thread, 'Give it to research.');
  x.plays('primary', slowly(5_000, says('Research has done it.')));
  await soon(x, 'the report is told', () => x.runs("link = 'report' AND state = 'running'").length === 1);
  const [report] = x.runs("link = 'report'");
  assert.ok(report);
  x.playsWhen('primary', 'Now ask research which colour', consult('research', 'Which colour?'), says('Red.'));
  x.plays('research/consult', says('Red.'));
  const id = x.say(thread, 'Now ask research which colour.');
  assert.notEqual(id, report.id, 'the owner is told which run answers');
  await soon(x, 'it is answered', () => x.run(id).state === 'succeeded');
  await x.quiet();
  assert.deepEqual(
    (await x.results(id)).map((r) => [r.error, r.facts['state']]),
    [[false, 'succeeded']],
  );
  assert.deepEqual([x.run(id).source, x.run(id).rootId, x.run(id).link], ['owner', id, undefined]);
  assert.equal(x.run(report.id).link, 'report', 'its depth stays as it was');
  const read = x.store.readTx((r) =>
    r.prepare("SELECT run_id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY id").all([thread]),
  );
  assert.equal(read.at(-1)?.['run_id'], id);
  assert.deepEqual(
    x
      .messages(thread)
      .filter((m) => m.role === 'bot')
      .map((m) => m.text),
    ['Given.', 'Research has done it.', 'Red.'],
  );
});

test('owner.next_run: a report that waits for the owner makes room for what they write', async (t) => {
  const x = await delegationLab(t);
  x.tx((tx) => {
    signed(tx, {
      ...{ kind: 'bot_permission', key: 'primary.tools.allow', value: ['board'], at: x.clock.now() },
    });
  });
  const thread = x.chat();
  x.plays('primary', handoff('research', { title: 'It', body: 'Do it.' }), says('Given.'));
  x.plays('research/task', says('It is done.'));
  x.plays('primary', calls({ name: 'board', args: { op: 'write', text: 'Done.' } }));
  await x.talk(thread, 'Give it to research, and note it on the board.');
  await soon(x, 'the report waits', () => x.asks().length === 1);
  x.always('primary', (text) =>
    says(text.includes('What time is it?') ? 'It is noon.' : 'It waits for your word.'),
  );
  const from = x.clock.now();
  const id = x.say(thread, 'What time is it?');
  await soon(x, 'it is answered', () => x.run(id).state === 'succeeded');
  assert.ok(x.clock.now() - from < MINUTE);
  assert.equal(x.run(id).link, undefined);
  assert.equal(x.messages(thread).at(-1)?.text, 'It is noon.');
  const told = x.requests('primary').find((r) => r.includes('has written a message meanwhile'));
  assert.match(told ?? '', /answered as soon as you end/);
});

test('owner.next_run: a word in the thread of a child is left for the run after it', async (t) => {
  const x = await delegationLab(t);
  x.plays('primary', spawn('A', ['memory']), says('Started.'), says('A it is.'));
  x.plays('primary/child', slowly(5_000, says('A.')));
  await x.talk(x.chat(), 'Split it.');
  await soon(x, 'it is at work', () => x.runs("link = 'spawn' AND state = 'running'").length === 1);
  const [child] = x.runs("link = 'spawn'");
  assert.ok(child);
  // This thread began with what the child was told, so its next run reads that too.
  x.playsWhen('primary/child', 'And what of B?', says('B too.'));
  const id = x.say(child.threadId, 'And what of B?');
  await x.quiet();
  assert.notEqual(id, child.id);
  assert.deepEqual([x.run(id).state, x.run(child.id).state], ['succeeded', 'succeeded']);
  const asked = x.requests('primary/child').map((r) => r.includes('And what of B?'));
  assert.deepEqual(asked, [false, true]);
  assert.deepEqual(
    x
      .messages(child.threadId)
      .filter((m) => m.role === 'bot')
      .map((m) => m.text),
    ['A.', 'B too.'],
  );
});

test('child.deadline: a card of a child whose talk has ended stays as long as it says', async (t) => {
  const x = await delegationLab(t);
  x.tx((tx) => {
    signed(tx, {
      ...{ kind: 'bot_permission', key: 'primary.tools.allow', value: ['board'], at: x.clock.now() },
    });
  });
  x.plays('primary', spawn('A', ['board']), says('Started.'), says('It is written.'));
  x.plays(
    'primary/child',
    calls({ name: 'board', args: { op: 'write', text: 'x' } }),
    slowly(5 * MINUTE, says('Written.')),
  );
  await x.talk(x.chat(), 'Split it.');
  await soon(x, 'it asks', () => x.asks().length === 1);
  const [a] = x.asks();
  const [child] = x.runs("link = 'spawn'");
  assert.ok(a && child);
  await x.wait(40 * MINUTE);
  assert.deepEqual([x.asks().length, x.run(child.id).state], [1, 'needs_owner']);
  x.decide(a.id, 'once');
  await x.quiet();
  assert.equal(x.run(child.id).state, 'succeeded', 'with the time that it had left');
  assert.equal(x.outside.board.ran.length, 1);

  // A second one is answered by nobody: its card ends when it says, and the child goes on and ends.
  x.plays('primary', spawn('B', ['board']), says('Started.'), says('Nobody has answered.'));
  x.plays('primary/child', calls({ name: 'board', args: { op: 'write', text: 'y' } }), says('Not written.'));
  await x.talk(x.chat(), 'Split it again.');
  await soon(x, 'it asks', () => x.asks().length === 1);
  const second = x.asks()[0]?.id ?? '';
  await x.wait(61 * MINUTE);
  await x.quiet();
  assert.equal(x.action(second).state, 'expired');
  assert.equal(x.runs("link = 'spawn'").at(-1)?.state, 'succeeded');
});

test('child.deadline: while the one above is there, waiting for the owner counts as before', async (t) => {
  const x = await delegationLab(t);
  x.tx((tx) => {
    signed(tx, {
      ...{ kind: 'bot_permission', key: 'primary.tools.allow', value: ['board'], at: x.clock.now() },
    });
  });
  x.plays('primary', spawn('A', ['board'], { deadlineSeconds: 60 }), slowly(5 * MINUTE, says('Started.')));
  x.plays('primary/child', calls({ name: 'board', args: { op: 'write', text: 'x' } }));
  x.say(x.chat(), 'Split it.');
  await soon(x, 'it asks', () => x.asks().length === 1);
  await x.wait(MINUTE);
  const [child] = x.runs("link = 'spawn'");
  assert.deepEqual([child?.state, child?.stateReason], ['cancelled', 'deadline']);
});
