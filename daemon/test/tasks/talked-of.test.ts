import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { type Decides, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { SECOND, lines } from '../support/two-models.ts';

const DAY = 86_400_000;
const place = (label: string): JsonObject => ({ label, name: null, site: null });
const need = (name: string, type: string): JsonObject => ({
  ...{ name, type, required: true, choices: [], assume: null },
});
const writes = (said: string): JsonObject => {
  if (said.includes('invoices'))
    return proposal({
      ...{ title: 'Invoices', when: 'This is how I want my invoices done' },
      steps: [{ words: 'rename them by date', source: null }],
    });
  return proposal({
    ...{ title: 'Rental car', when: 'Whenever I ask for a rental car' },
    ...{ sources: [place('Rondo')], inputs: [need('place', 'place'), need('dates', 'days')] },
  });
};
const TEACHES = 'Whenever I ask for a rental car, check Rondo.';

async function talk(t: TestContext, o: Parameters<typeof teachDay>[1] = {}) {
  const mind: { decides: Decides } = { decides: () => null };
  const left: string[] = [];
  const decides: Decides = (words) => {
    left.push(words);
    return mind.decides(words);
  };
  const chat = decidesBy(decides, () => says('I will see to it.'));
  const d = await teachDay(t, { writes, chat, ...o });
  const thread = await d.thread();
  const tell = async (words: string): Promise<string> => {
    const state = await d.ask(thread, words);
    assert.ok(
      ['succeeded', 'needs_owner'].includes(state),
      `${words}: ${state} ${d.lines.slice(-6).join('')}`,
    );
    return d.said(thread).text;
  };
  await tell(TEACHES);
  const task = d.file('bots/primary/skills/rental-car/task.json');
  assert.ok(task !== null);
  /** The task as it was taught, and the rules of the bot. */
  const state = () => ({
    isSame: d.file('bots/primary/skills/rental-car/task.json') === task,
    rules: (d.file('bots/primary/corrections.md') ?? '').split('\n').filter((l) => l.startsWith('- ')).length,
  });
  return { d, thread, tell, mind, left, state };
}

test('another model is a choice and no rule, and "take it back" is of what was answered last (R-509)', async (t) => {
  const { d, thread, tell, state } = await talk(t, { signIns: [SECOND] });
  await tell('Always answer me in short sentences.');
  assert.deepEqual(state(), { isSame: true, rules: 1 });
  for (const words of [
    'Switch to second from now on.',
    'Take it back.',
    'Always use second.',
    'Take it back.',
  ]) {
    const before = lines(d, thread).length;
    await tell(words);
    assert.deepEqual(state(), { isSame: true, rules: 1 }, words);
    assert.equal(lines(d, thread).length, before + 1, `${words} is answered by the control of the models`);
    const isBack = words.startsWith('Take');
    assert.match(lines(d, thread).at(-1) ?? '', isBack ? /^Taken back\. .*main/ : /second/, words);
  }
});

test('another job is another task, and a wish for all work is no rule of the task that was talked of', async (t) => {
  const { d, tell, mind, left, state } = await talk(t);
  mind.decides = (words) => ({ as: words.startsWith('This is how') ? 'task' : 'bot_rule' });
  assert.match(
    await tell('This is how I want my invoices done: download them, rename them by date, put them in Taxes.'),
    /^Learnt as \*\*Invoices\*\*/,
  );
  assert.ok(d.task('invoices') !== null);
  assert.deepEqual(state(), { isSame: true, rules: 0 });

  await tell('Never email my boss.');
  assert.ok(left.includes('Never email my boss.'), 'code is not sure of it');
  assert.deepEqual(state(), { isSame: true, rules: 1 });
  assert.equal(d.task('invoices')?.rules.length, 0);
});

test('"not that one" is of the answer before it, and of no task of an earlier day', async (t) => {
  const { d, tell } = await talk(t);
  await tell('Rental car, please.');
  assert.equal(d.rows('SELECT 1 FROM task_runs').length, 1);
  d.later(20 * DAY);
  await tell('Which of these shirts is better?');
  assert.equal(await tell('Not that one.'), 'I will see to it.');
  assert.deepEqual(d.task('rental-car')?.notFor, []);
});

test('days that were said for another time are asked again', async (t) => {
  const { d, tell } = await talk(t);
  const plans = () =>
    d
      .rows('SELECT plan FROM task_runs ORDER BY rowid')
      .map((x) => JSON.parse(String(x['plan'])) as { inputs: { name: string }[]; missing: string[] });
  await tell('Rental car in Lisbon, 12 to 19 January, please.');
  assert.deepEqual(
    plans()[0]?.inputs.map((i) => i.name),
    ['place', 'dates'],
  );
  // On the same day the talk still holds them.
  await tell('Rental car once more, please.');
  assert.deepEqual(plans()[1]?.missing, []);
  d.later(40 * DAY);
  await tell('Rental car, please.');
  assert.deepEqual([plans()[2]?.inputs, plans()[2]?.missing], [[], ['place', 'dates']]);
});

test('"take it back" is of the card that came last, also when the clock was put back before it (R-509)', async (t) => {
  const { d, thread, tell, state } = await talk(t, { signIns: [SECOND] });
  // No request may be older than the daemon.
  d.host.clock.set(3 * 3_600_000);
  await tell('Always answer me in short sentences.');
  d.host.clock.set(-3_600_000);
  await tell('Switch to second from now on.');
  await tell('Take it back.');
  assert.deepEqual(state(), { isSame: true, rules: 1 });
  assert.match(lines(d, thread).at(-1) ?? '', /^Taken back\. .*main/);
});
