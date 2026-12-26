import assert from 'node:assert/strict';
import { test } from 'node:test';
import { delegationLab, handoff, slowly, spawn } from '../support/delegation-lab.ts';
import { BACKGROUND, MAIN, calls, says } from '../support/loop-lab.ts';

const look = (query: string) => calls({ name: 'memory', args: { op: 'search', query } });
const LINE = /this has taken several steps/;

test('long_work.leaves_thread: a long piece of work goes on beside the talk, and what came of it arrives once', async (t) => {
  const x = await delegationLab(t);
  // It does not think of it by itself, and is told after six steps.
  x.plays(
    'primary',
    ...['a', 'b', 'c', 'd', 'e', 'f'].map(look),
    spawn('The market', ['memory']),
    says('It has started.'),
  );
  x.plays(
    'primary/child',
    look('the-step-of-the-child'),
    slowly(60_000, says('Three makers share the market.')),
  );
  const thread = x.chat();
  const id = await x.talk(thread, 'Look into the whole market.');
  assert.equal(x.run(id).state, 'succeeded');
  const asked = x.requests('primary');
  assert.deepEqual(
    asked.map((r) => LINE.test(r)),
    [...Array<boolean>(6).fill(false), true, true],
  );
  const [child] = x.runs("link = 'spawn'");
  assert.equal(child?.state, 'running');

  x.plays('primary', says('Dinner is at eight.'), says('Three makers share it.'));
  const second = await x.talk(thread, 'What time is dinner?');
  assert.equal(x.run(second).state, 'succeeded');
  assert.equal(x.run(child.id).state, 'running', 'it works on meanwhile');
  assert.notEqual(x.run(second).rootId, id);
  assert.doesNotMatch(x.requests('primary').at(-1) ?? '', /the-step-of-the-child/);
  await x.wait(60_000);
  await x.quiet();
  assert.equal(x.run(child.id).state, 'succeeded');
  const brought = x.requests('primary').filter((r) => r.includes('Three makers share the market.'));
  assert.equal(brought.length, 1);
  assert.deepEqual(
    x
      .messages(thread)
      .slice(-2)
      .map((m) => m.text),
    ['Chief of staff answered: Three makers share the market.', 'Three makers share it.'],
  );
  const news = x.runs("link = 'result'");
  assert.deepEqual([news.length, news[0]?.rootId, news[0]?.parentId], [1, id, id]);

  // No other bot is told so, and neither is a run that has begun something in time.
  x.plays('research', ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(look), says('Done.'));
  await x.talk(x.chat({ bot: 'research' }), 'Look into it.');
  assert.ok(!x.requests('research').some((r) => LINE.test(r)));
  const before = x.requests('primary').length;
  x.plays(
    'primary',
    handoff('research', { body: 'Do it.' }),
    ...['a', 'b', 'c', 'd', 'e', 'f', 'g'].map(look),
    says('Done.'),
  );
  x.plays('research/task', slowly(5_000, says('Done.')));
  await x.talk(x.chat(), 'Give it to research, and look too.');
  assert.ok(
    !x
      .requests('primary')
      .slice(before)
      .some((r) => LINE.test(r)),
  );
});

test('spawn: from another chat nobody can look at a child, tell it more or stop it', async (t) => {
  const x = await delegationLab(t);
  const of = (op: string, childRunId: string, more = {}) =>
    calls({ name: 'spawn_task', args: { op, childRunId, ...more } });
  let child = '';
  const id = () => child;
  x.plays('primary', spawn('A part', ['memory'], { deadlineSeconds: 600 }), says('Started.'));
  x.plays(
    'primary/child',
    slowly(30_000, look('first')),
    slowly(30_000, says('Red.')),
    slowly(30_000, says('Blue.')),
  );
  const root = await x.talk(x.chat(), 'Split it.');
  child = x.runs("link = 'spawn'")[0]?.id ?? '';
  const other = async (turn: ReturnType<typeof of>): Promise<{ text: string; facts: object }> => {
    x.plays('primary', turn, says('So.'));
    const run = await x.talk(x.chat(), 'Look at it.');
    return (await x.results(run)).at(-1) ?? { text: '', facts: {} };
  };
  for (const op of ['check', 'stop']) assert.match((await other(of(op, id()))).text, /^not_found: /);
  assert.match((await other(of('message', id(), { text: 'More.' }))).text, /^not_found: /);
  assert.equal(x.run(child).state, 'running');
  assert.equal(x.run(root).state, 'succeeded');
});

test('spawn: what a child is at is said by itself, and not by another run of its chat', async (t) => {
  const x = await delegationLab(t);
  const thread = x.chat();
  x.plays('primary', spawn('A part', ['memory'], { deadlineSeconds: 600 }), says('Started.'));
  x.plays('primary/child', slowly(60_000, says('Red.')));
  const root = await x.talk(thread, 'Split it.');
  const child = x.runs("link = 'spawn'")[0] ?? assert.fail('a child');
  const at = (runId: string, summary: string): void =>
    x.tx((tx) => {
      const payload = { runId, tool: 'memory', summary };
      tx.append({ type: 'step.progress', threadId: child.threadId, payload });
    });
  at(child.id, 'Counts the red ones');
  at(root, 'Something else');
  x.plays(
    'primary',
    calls({ name: 'spawn_task', args: { op: 'check', childRunId: child.id } }),
    says('It counts.'),
  );
  const [checked] = await x.results(await x.talk(thread, 'How far is it?'));
  assert.equal(checked?.facts['progress'], 'Counts the red ones');
});

test('spawn: a child is looked at, told more and stopped by the run that began it', async (t) => {
  const x = await delegationLab(t);
  const child = () => x.runs("link = 'spawn'").at(-1)?.id ?? '';
  const of =
    (op: string, more = {}) =>
    () =>
      calls({ name: 'spawn_task', args: { op, childRunId: child(), ...more } });
  x.plays(
    'primary',
    spawn('A part', ['memory'], { deadlineSeconds: 600 }),
    of('check'),
    of('message', { text: 'Only the red ones.' }),
    says('Told.'),
    says('Red it is.'),
  );
  x.plays('primary/child', slowly(5_000, look('ones')), says('Red.'));
  const id = await x.talk(x.chat(), 'Split it.');
  const [begun, checked, told] = await x.results(id);
  assert.deepEqual(begun?.facts['childRunId'], child());
  assert.equal(checked?.facts['state'], 'running');
  assert.equal(checked?.facts['deadlineAt'], x.run(child()).deadlineAt);
  assert.deepEqual(told?.facts, { delivered: true });
  await x.wait(5_000);
  await x.quiet();
  assert.match(
    x.requests('primary/child').at(-1) ?? '',
    /whoever gave you this work adds the following.*Only the red ones\./s,
  );

  x.plays(
    'primary',
    spawn('B part', ['memory']),
    of('stop'),
    of('stop'),
    of('message', { text: 'x' }),
    says('Stopped.'),
  );
  x.plays('primary/child', slowly(60_000, says('Late.')));
  const second = await x.talk(x.chat(), 'Split it again.');
  const texts = (await x.results(second)).slice(1).map((r) => r.facts);
  assert.deepEqual(texts, [
    { state: 'cancelled' },
    { state: 'cancelled' },
    { delivered: false, state: 'cancelled' },
  ]);
  await x.quiet();
  assert.deepEqual([x.run(child()).state, x.run(child()).stateReason], ['cancelled', 'parent']);
  assert.equal(x.runs("link = 'result'").filter((r) => r.rootId === second).length, 0, 'it knows');
});

test('child.models: each tier is a role of the bot that works, and the choice of a talk stays with it', async (t) => {
  const strong = { ...MAIN, model: 'strong' };
  const x = await delegationLab(t, { models: [MAIN, BACKGROUND, strong] });
  x.plays('primary', spawn('A', ['memory']), spawn('B', ['memory'], { tier: 'primary' }), says('Started.'));
  const thread = x.chat();
  x.tx((tx) => tx.prepare("UPDATE threads SET model_choice = 'writing' WHERE id = ?").run([thread]));
  await x.talk(thread, 'Split it.');
  await x.quiet();
  const models = (who: string): string[] =>
    x.seen
      .filter((s) => s.who === who)
      .map((s) => s.seen.model)
      .sort();
  assert.equal(models('primary')[0], 'strong');
  assert.deepEqual(models('primary/child'), ['background', 'main']);

  x.plays('primary', spawn('C', ['memory'], { tier: 'writing' }), says('No.'));
  const id = await x.talk(x.chat(), 'Write it.');
  assert.match((await x.results(id))[0]?.text ?? '', /^invalid_argument: spawn_task\.spawn: /);
  assert.equal(x.runs("link = 'spawn'").length, 2);
});

test('child.models: what is private goes to no provider that may learn from it, whichever bot works', async (t) => {
  const x = await delegationLab(t, { models: [MAIN, { ...BACKGROUND, provider: 'other' }] });
  x.plays('primary', spawn('A', ['memory']), says('Started.'));
  await x.talk(x.chat(), 'Split it.');
  await x.quiet();
  assert.ok(x.seen.some((s) => s.who === 'primary/child' && s.seen.provider === 'other'));
  const before = x.seen.filter((s) => s.seen.provider === 'other').length;
  x.allow('work', 'other', { background: 'background' }, { trains: 'unknown' });
  x.plays('primary', calls({ name: 'vault', args: { op: 'read' } }), spawn('B', ['memory']), says('So.'));
  await x.talk(x.chat(), 'Read the paper, and split it.');
  await x.quiet();
  assert.equal(x.seen.filter((s) => s.seen.provider === 'other').length, before);
  assert.equal(
    x.seen.findLast((s) => s.who === 'primary/child')?.seen.provider,
    'fake',
    'another one did it',
  );
});

test('child.strong: a wish for a strong model is kept with the part, and not one of whoever has read a stranger', async (t) => {
  const x = await delegationLab(t);
  const strong = spawn('A', ['memory'], { tier: 'strong' });
  const read = calls({ name: 'page', args: { op: 'read' } });
  x.plays('primary', strong, says('Started.'));
  const kept = (): (string | null | undefined)[][] =>
    x.runs("link = 'spawn'").map((r) => [r.tier, r.strength]);
  const thread = x.chat();
  await x.talk(thread, 'Split it.');
  assert.deepEqual(kept(), [['primary', 'strong']]);
  await x.quiet();
  x.forget();
  x.plays('primary', read, strong, says('Started.'));
  await x.talk(x.chat(), 'Read it and split it.');
  assert.deepEqual(kept().at(-1), ['primary', undefined]);
  await x.quiet();
});
