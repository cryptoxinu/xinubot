import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { decidesBy, proposal, teachDay } from '../support/teach-day.ts';

// No limit of a rule looks checked when no code checks it: the card of the rule says so.

const place = (label: string): JsonObject => ({ label, name: null, site: null });
const RENTAL = {
  ...{ title: 'Rental car', when: 'Whenever I ask for a rental car' },
  sources: [place('Hertz'), place('Sixt')],
};
const BY_WORDS = (rule: string): string => `"${rule}" is not checked automatically: I go by your words.`;
const SEVERAL = (rule: string): string =>
  `"${rule}" has more than one limit, so it is not checked automatically.`;

test('unchecked: a limit that code does not check says so on its card, and one that it does has no line', async (t) => {
  const d = await teachDay(t, {
    writes: () => proposal(RENTAL),
    chat: decidesBy(() => ({ as: 'task_rule', task: 'rental-car' })),
  });
  const thread = await d.thread();
  const tell = async (words: string): Promise<void> =>
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
  await tell('Whenever I ask for a rental car, check Hertz and Sixt.');
  const both = 'never above 900 euros or over 10 hours';
  for (const [rule, line, check] of [
    // The other side of a number, hours, and an amount in words that code does not count.
    ['nothing from 4 stars up', BY_WORDS, null],
    ['never more than 10 hours', BY_WORDS, null],
    ['10 hours max', BY_WORDS, null],
    ['under 2h', BY_WORDS, null],
    ['never book before 8 am', BY_WORDS, null],
    ['only one stop', BY_WORDS, null],
    ['never above thirty dollars', BY_WORDS, null],
    ['at least 20% off', BY_WORDS, null],
    // Two limits in one rule.
    ['between 100 and 200 dollars', SEVERAL, null],
    ['only above 4 stars, under 200 dollars', SEVERAL, null],
    [both, () => `In "${both}" the limit of 10 hours is not checked automatically.`, 'limit'],
    // At one place alone.
    [
      'never above 900 euros at Hertz',
      (x: string) => `"${x}" holds for one place, so it is not checked automatically.`,
      null,
    ],
    // For a time or a place that the task does not know.
    ['never above 900 euros in July', BY_WORDS, null],
    ['at most 200 dollars on Skylark', BY_WORDS, null],
    // In words or a language that code does not read.
    ['nunca más de 900 euros', BY_WORDS, null],
    ['pas plus de mille euros', BY_WORDS, null],
    ['enintään 900 euroa', BY_WORDS, null],
    ['не дороже 900 евро', BY_WORDS, null],
    ['nicht teurer als 900 Euro', BY_WORDS, null],
    ['cap it at 900 euros', BY_WORDS, null],
    // What is checked, and what is no limit.
    ['window seats only', null, null],
    ['at most 200 dollars', null, 'limit'],
    ['ask me before you book above 300 dollars', null, 'ask_before'],
    ['tell me when it is under 50 dollars', null, null],
  ] as const) {
    await tell(`Change Rental car: ${rule}.`);
    const said = d.task('rental-car')?.rules.at(-1);
    assert.deepEqual([said?.words, said?.check?.kind ?? null], [`${rule}.`, check], rule);
    assert.deepEqual(
      d.said(thread).receipts.flatMap((r) => r.lines),
      line === null ? [] : [{ text: line(rule), action: 'say' }],
      rule,
    );
  }
  assert.deepEqual(
    d.task('rental-car')?.sources.map((s) => s.label),
    ['Hertz', 'Sixt'],
  );
});

test('unchecked: however many there are, and whatever else is open, none goes without being said', async (t) => {
  const rules = [
    'never more than 10 hours',
    'never above thirty dollars',
    'nothing from 4 stars up',
    'exactly one stop',
  ];
  const d = await teachDay(t, {
    writes: () => proposal({ ...RENTAL, rules: rules.map((words) => ({ words, check: null })) }),
    chat: decidesBy(() => ({ as: 'task' })),
  });
  const thread = await d.thread();
  const words = `Whenever I ask for a rental car, check Hertz and Sixt, ${rules.join(', ')}.`;
  assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
  assert.deepEqual(
    d.task('rental-car')?.rules.map((r) => r.words),
    rules,
  );
  assert.deepEqual(
    d.said(thread).receipts.flatMap((r) => r.lines.map((l) => l.text)),
    [`These limits are not checked automatically: "${rules.slice(0, 3).join('", "')}" and 1 more.`],
  );
});

test('unchecked: an older rule that is stricter is said to stand, and one tap changes it', async (t) => {
  const d = await teachDay(t, {
    writes: () => proposal(RENTAL),
    chat: decidesBy(() => ({ as: 'task_rule', task: 'rental-car' })),
  });
  const thread = await d.thread();
  const tell = async (words: string): Promise<void> =>
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-8).join(''));
  const rules = (): string[] => (d.task('rental-car')?.rules ?? []).map((r) => r.words);
  await tell('Whenever I ask for a rental car, check Hertz and Sixt.');
  const old = 'only cars under 10 hours for under $200';
  await tell(`Change Rental car: ${old}.`);
  await tell('Change Rental car: up to $300.');
  assert.deepEqual(rules(), [`${old}.`, 'up to $300.']);
  const next = 'only cars under 10 hours for under $300';
  const say = `Change Rental car: ${next}`;
  assert.deepEqual(
    d.said(thread).receipts.flatMap((r) => r.lines),
    [{ text: `"${old}" is stricter and still stands. Change it to "${next}"?`, action: 'say', say }],
  );
  await tell(say);
  assert.deepEqual(rules(), [next]);
});
