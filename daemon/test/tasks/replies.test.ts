import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { ModelRequest } from '../../src/models/types.ts';
import { barePrices } from '../../src/tasks/inputs/budgets.ts';
import { readFields, replyInputs } from '../../src/tasks/inputs/reply.ts';
import {
  type InputValue,
  type Resolved,
  labelsOfInputs,
  questionFor,
  shownValue,
} from '../../src/tasks/inputs/resolve.ts';
import type { TaskInput } from '../../src/tasks/schema/types.ts';
import type { WriterParts } from '../../src/tasks/teach/writer.ts';
import { FakeClock } from '../support/fake-clock.ts';

/*
 * Which words of an answer settle which question. Each sentence goes straight to the reader of the reply, with the real call
 * of the writer and a scripted model behind it. unsettled.test.ts takes one of each kind through the whole daemon.
 */

const HOTEL = 'hotel budget';
type Remembered = boolean | 'flight' | 'hotel' | 'passengers';
function knownBefore(remembered: Remembered): InputValue[] {
  if (remembered === false) return [];
  if (remembered === true) return [{ name: HOTEL, value: '150 euros', from: 'memory', isOpen: true }];
  if (remembered === 'passengers')
    return [{ name: 'passengers', value: 'five', from: 'memory', isOpen: true }];
  return [{ name: `${remembered} budget`, value: '120 euros', from: 'memory' }];
}

async function answer(
  t: TestContext,
  name: string,
  type: string,
  text: string,
  fallback?: string | JsonObject,
  remembered: Remembered = true,
  choices = type === 'choice' ? ['Hertz', 'Sixt'] : [],
  readings?: readonly JsonObject[],
  limit?: string,
) {
  const requests: string[] = [];
  const steps: unknown[] = [];
  const inputs = [
    { name, type, required: true, choices, assume: null },
    { name: HOTEL, type: 'money', required: true, choices: [], assume: null },
  ] as unknown as TaskInput[];
  const before = knownBefore(remembered);
  const run: Resolved = {
    inputs: before,
    missing: inputs.map((i) => i.name).filter((n) => !before.some((b) => b.name === n)),
  };
  const ref = { provider: 'fake', model: 'small' };
  const reply = (body: string): JsonObject => {
    const names = (/<names>\n([^]*?)\n<\/names>/.exec(body)?.[1] ?? '').split('\n');
    if (typeof fallback !== 'object')
      return Object.fromEntries(
        names.map((n) => [n, (n === name ? choices[0] : undefined) ?? fallback ?? null]),
      );
    // The provider holds an answer against the schema: one with a field too many or too few never arrives.
    const given = Object.keys(fallback);
    return given.length === names.length && names.every((n) => given.includes(n)) ? fallback : {};
  };
  const writer = {
    ...{ clock: new FakeClock(), log: () => ({ info: () => undefined }) },
    redactor: () => ({ redact: (body: string) => ({ text: body }) }),
    client: () => ({
      async *stream(r: ModelRequest) {
        const body = r.messages
          .flatMap((m) => m.content.map((c) => (c.type === 'text' ? c.text : '')))
          .join('');
        requests.push(body);
        if ('step' in r.attempts) steps.push(r.attempts.step);
        if (limit !== undefined)
          await r.attempts.before({ ref, attempt: 1, requestBytes: 100, worstCaseMicro: 1, priceVersion: 1 });
        const verdict = readings?.[requests.length - 1];
        await Promise.resolve();
        yield { type: 'text', index: 0, text: JSON.stringify(verdict ?? reply(body)), done: true };
        yield { type: 'stop', ref, reason: 'end' };
      },
    }),
    ...{ allowed: () => (chain: unknown) => chain, chain: () => Promise.resolve([ref]) },
    budget: () => ({ quiet: () => ({}), reserve: () => ({ ok: false, limit }) }),
  } as unknown as WriterParts;
  const ctx = {
    stepId: 'step',
    runId: 'run',
    bot: 'primary',
    space: 'personal',
    threadId: 'thread',
    signal: t.signal,
  };
  // Exercise the field reader separately for the clause, label and number tables.
  const reviewed =
    readings === undefined && !barePrices(text, inputs)
      ? undefined
      : await replyInputs(writer, ctx, inputs, run, text, '2026-12-28');
  const found = reviewed?.values ?? (await readFields(writer, ctx, inputs, run, text, '2026-12-28'));
  const all = inputs.flatMap(
    (i) => found.find((f) => f.name === i.name) ?? before.find((b) => b.name === i.name) ?? [],
  );
  const missing = inputs.map((i) => i.name).filter((n) => !all.some((x) => x.name === n));
  const result = () => ({
    task: {
      inputs: Object.fromEntries(all.map((i) => [i.name, shownValue(i.value)])),
      leftOpen: missing,
      provenance: Object.fromEntries(
        all.map((i) => [i.name, i.isOpen === true ? { from: i.from, notSettled: true } : { from: i.from }]),
      ),
    } as JsonObject,
    labels: { ...labelsOfInputs(all, 'personal') } as JsonObject,
  });
  return { inputs: all, missing, result, requests, reviewed, steps };
}

const hotel = { name: 'hotel budget', value: '150 euros', from: 'memory', isOpen: true };

for (const words of ['not for Hertz', 'not for “Hertz”', 'Hertz or Sixt']) {
  test(`tasks.choice: neither code nor the writer settles "${words}"`, async (t) => {
    const plan = await answer(t, 'company', 'choice', words);
    assert.deepEqual(plan.inputs, [hotel]);
    assert.deepEqual(plan.missing, ['company']);
    assert.deepEqual(plan.result().task['leftOpen'], ['company']);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.choice: the writer can still read a separate budget beside a refusal', async (t) => {
  const words = 'not for Hertz, 180 EUR instead of 220 EUR';
  const plan = await answer(t, 'company', 'choice', words, '180 EUR', false);
  assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '180 EUR', from: 'answer' }]);
  assert.deepEqual(plan.missing, ['company']);
  assert.equal(plan.requests.length, 1);
  assert.match(plan.requests[0] ?? '', /<names>\nhotel budget\n<\/names>/);
});

test('tasks.choice: a positive alternative after a quoted refusal counts', async (t) => {
  const plan = await answer(t, 'company', 'choice', 'Not for “Hertz”, Sixt please.');
  assert.deepEqual(plan.inputs, [{ name: 'company', value: 'Sixt', from: 'answer' }, hotel]);
  assert.deepEqual(plan.missing, []);
  assert.deepEqual(plan.requests, []);
});

for (const [choice, amount, writer] of [
  ['Not for “Hertz”, Sixt please.', '180 EUR', false],
  ['Not for “Hertz”, Sixt please.', 'now 180 EUR instead of 220 EUR', true],
  ['Not for Hertz; Sixt please!', '180 EUR', false],
  ['Not for Hertz. Sixt please.', '180 EUR', false],
  ['Not for “Hertz”\nSixt please.', '180 EUR', false],
] as const) {
  test(`tasks.boundaries: "${choice} Hotel budget: ${amount}."`, async (t) => {
    const words = `${choice} Hotel budget: ${amount}.`;
    const plan = await answer(t, 'company', 'choice', words, '180 EUR', false);
    assert.deepEqual(plan.inputs, [
      { name: 'company', value: 'Sixt', from: 'answer' },
      { name: 'hotel budget', value: '180 EUR', from: 'answer' },
    ]);
    assert.deepEqual(plan.missing, []);
    assert.equal(plan.requests.length, writer ? 1 : 0);
    if (writer) {
      assert.match(plan.requests[0] ?? '', /<names>\nhotel budget\n<\/names>/);
      assert.ok(plan.requests[0]?.includes(choice));
    }
  });
}

for (const choice of [
  'Hertz or Sixt',
  'Not for Hertz and Sixt',
  'Not for “Hertz”, or for Sixt',
  'Neither Hertz, nor Sixt',
  'Neither Hertz\nnor Sixt',
  'Not for “Hertz”,\nor for Sixt',
]) {
  test(`tasks.boundaries: "${choice}" stays open beside a labelled amount`, async (t) => {
    const plan = await answer(t, 'company', 'choice', `${choice}. Hotel budget: 180 EUR.`, undefined, false);
    assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '180 EUR', from: 'answer' }]);
    assert.deepEqual(plan.missing, ['company']);
    assert.deepEqual(plan.result().task['leftOpen'], ['company']);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.boundaries: a continued refusal leaves just the labelled amount for the writer', async (t) => {
  const words = 'Neither Hertz\nnor Sixt. Hotel budget: now 180 EUR instead of 220 EUR.';
  const plan = await answer(t, 'company', 'choice', words, '180 EUR', false);
  assert.deepEqual(plan.result().task['inputs'], { 'hotel budget': '180 EUR' });
  assert.deepEqual(plan.missing, ['company']);
  assert.equal(plan.requests.length, 1);
  assert.match(plan.requests[0] ?? '', /<names>\nhotel budget\n<\/names>/);
});

for (const [words, chosen] of [
  ['Not for Hertz, Sixt please with my usual hotel budget.', true],
  ['Not for Hertz, Sixt please with my usual hotel-budget.', true],
  ['Not for Hertz, Sixt please with my usual hotel  budget.', true],
  ['Not for\nHertz with my usual hotel budget.', false],
  ['Not for Hertz\nSixt please with my usual hotel budget.', true],
  ['Neither Hertz\nnor Sixt with my usual hotel budget.', false],
  ['Not for Hertz or Sixt with my usual hotel budget.', false],
  ['Hertz or Sixt with my usual hotel budget.', false],
] as const) {
  test(`tasks.boundaries: "${words}" with the hotel budget settled`, async (t) => {
    const plan = await answer(t, 'company', 'choice', words, undefined, 'hotel');
    const room = { name: 'hotel budget', value: '120 euros', from: 'memory' };
    const company = { name: 'company', value: 'Sixt', from: 'answer' };
    assert.deepEqual(plan.inputs, chosen ? [company, room] : [room]);
    assert.deepEqual(plan.missing, chosen ? [] : ['company']);
    const { task } = plan.result();
    assert.deepEqual(task['leftOpen'], plan.missing);
    assert.deepEqual(task['provenance'], {
      ...(chosen ? { company: { from: 'answer' } } : {}),
      'hotel budget': { from: 'memory' },
    });
    assert.deepEqual(plan.requests, []);
  });
}

for (const [name, options, words] of [
  ['accommodation', ['hotel', 'apartment'], 'Hotel budget: 180 EUR.'],
  ['accommodation', ['hotel', 'apartment'], 'Hotel-budget: EUR 180.'],
  ['billing currency', ['EUR', 'USD'], 'Hotel budget: 180 EUR.'],
  ['billing currency', ['EUR', 'USD'], 'Hotel budget: EUR 180.'],
  ['billing currency', ['EUR', 'USD'], 'EUR 180.'],
  ['billing currency', ['EUR', 'USD'], '180 EUR.'],
  ['billing currency', ['EUR', 'USD'], 'Hotel budget:\nEUR 180.'],
] as const) {
  test(`tasks.boundaries: "${words}" alone does not choose the ${name}`, async (t) => {
    const plan = await answer(t, name, 'choice', words, undefined, false, [...options]);
    assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '180 EUR', from: 'answer' }]);
    assert.deepEqual(plan.missing, [name]);
    const { task } = plan.result();
    assert.deepEqual(task['leftOpen'], [name]);
    assert.deepEqual(task['provenance'], { 'hotel budget': { from: 'answer' } });
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of ['Hotel budget: EUR 180 or USD 220.', 'EUR 180 or USD 220.']) {
  test(`tasks.amounts: neither code nor the writer picks one of "${words}"`, async (t) => {
    const plan = await answer(t, 'billing currency', 'choice', words, 'EUR 180', false, ['EUR', 'USD']);
    assert.deepEqual(plan.inputs, []);
    assert.deepEqual(plan.missing, ['billing currency', 'hotel budget']);
    const { task } = plan.result();
    assert.deepEqual(task['leftOpen'], plan.missing);
    assert.deepEqual(task['provenance'], {});
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.amounts: billing on one line and passengers on the next give no budget', async (t) => {
  const plan = await answer(t, 'passengers', 'number', 'Bill in EUR\n2 passengers', '2', false);
  assert.deepEqual(plan.inputs, [{ name: 'passengers', value: '2', from: 'answer' }]);
  assert.deepEqual(plan.missing, ['hotel budget']);
  const { task } = plan.result();
  assert.deepEqual(task['leftOpen'], plan.missing);
  assert.deepEqual(task['provenance'], { passengers: { from: 'answer' } });
  assert.deepEqual(plan.requests, []);
});

test('tasks.amounts: a budget label on the preceding line still owns its amount', async (t) => {
  const plan = await answer(t, 'flight budget', 'money', 'Hotel budget:\nEUR 180.', 'EUR 180', false);
  assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '180 EUR', from: 'answer' }]);
  assert.deepEqual(plan.result().task['leftOpen'], ['flight budget']);
  assert.deepEqual(plan.requests, []);
});

test('tasks.boundaries: an explicit billing choice survives a different budget currency', async (t) => {
  const words = 'USD please with a hotel  budget of EUR 180.';
  const plan = await answer(t, 'billing currency', 'choice', words, undefined, false, ['EUR', 'USD']);
  assert.deepEqual(plan.inputs, [
    { name: 'billing currency', value: 'USD', from: 'answer' },
    { name: 'hotel budget', value: '180 EUR', from: 'answer' },
  ]);
  assert.deepEqual(plan.missing, []);
  assert.deepEqual(plan.requests, []);
});

for (const settled of ['flight', 'hotel'] as const) {
  for (const amount of ['180 EUR', '180 EUR instead of 220 EUR']) {
    test(`tasks.boundaries: "${amount}" excludes both budgets with ${settled} settled`, async (t) => {
      const words = `${amount} (not for the flight budget or my hotel budget)`;
      const plan = await answer(t, 'flight budget', 'money', words, '180 EUR', settled);
      assert.deepEqual(plan.inputs, [{ name: `${settled} budget`, value: '120 euros', from: 'memory' }]);
      assert.deepEqual(plan.missing, [settled === 'flight' ? 'hotel budget' : 'flight budget']);
      assert.deepEqual(plan.requests, []);
    });
  }
}

for (const remembered of [true, false]) {
  for (const words of [
    '180 EUR (not for the flight budget or my hotel budget)',
    '180 EUR (not for my hotel budget or the flight budget)',
    '180 EUR, not for the flight budget and for my hotel budget',
    '180 EUR, neither for my flight budget nor for my hotel budget',
    '180 EUR, not for the flight budget, or for my hotel budget',
    '180 EUR (not for the flight budget or the hotel budget)',
    '180 EUR (not for the “hotel-budget” or the flight  budget)',
    '180 EUR, not for the flight budget and the hotel budget',
    '180 EUR instead of 220 EUR, not for the flight budget or the hotel budget',
  ]) {
    test(`tasks.coordinated: ${remembered ? 'one remembered' : 'both missing'} "${words}"`, async (t) => {
      const plan = await answer(t, 'flight budget', 'money', words, '180 EUR', remembered);
      assert.deepEqual(plan.inputs, remembered ? [hotel] : []);
      assert.deepEqual(plan.missing, remembered ? ['flight budget'] : ['flight budget', 'hotel budget']);
      assert.deepEqual(plan.requests, []);
    });
  }
}

test('tasks.coordinated: a separate positive label keeps its amount', async (t) => {
  const words = 'Not for the flight budget or the hotel budget. Hotel budget: 1.200,50 EUR.';
  const plan = await answer(t, 'flight budget', 'money', words);
  assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '1200.50 EUR', from: 'answer' }]);
  assert.deepEqual(plan.missing, ['flight budget']);
});

test('tasks.budget: a single amount answers the missing budget alone', async (t) => {
  const plan = await answer(t, 'flight budget', 'money', '900 euros');
  assert.deepEqual(plan.inputs, [{ name: 'flight budget', value: '900 EUR', from: 'answer' }, hotel]);
});

test('tasks.text: the missing description still takes the whole answer', async (t) => {
  const plan = await answer(t, 'trip purpose', 'text', 'A weekend with friends.');
  assert.deepEqual(plan.inputs, [
    { name: 'trip purpose', value: 'A weekend with friends', from: 'answer' },
    hotel,
  ]);
});

test('tasks.named: an amount labelled for the hotel answers only that question', async (t) => {
  const plan = await answer(t, 'flight budget', 'money', 'Hotel budget: 180 euros.');
  assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '180 EUR', from: 'answer' }]);
  assert.deepEqual(plan.missing, ['flight budget']);
});

test('tasks.both: the missing amount and a named correction have separate values', async (t) => {
  const plan = await answer(t, 'flight budget', 'money', '900 euros, hotel budget: 180 euros.');
  assert.deepEqual(plan.inputs, [
    { name: 'flight budget', value: '900 EUR', from: 'answer' },
    { name: 'hotel budget', value: '180 EUR', from: 'answer' },
  ]);
});

for (const [words, flight, room] of [
  ['Flight budget: 180 EUR. Hotel budget: 180 EUR.', '180 EUR', '180 EUR'],
  ['Flight budget: 900 euros. Hotel budget: 180 euros.', '900 EUR', '180 EUR'],
  ['Hotel budget: 180,25 euros. Flight budget: 1,200.50 euros.', '1200.50 EUR', '180.25 EUR'],
  ['Flight budget: 1.200,50 euros, hotel budget: 180.25 euros.', '1200.50 EUR', '180.25 EUR'],
] as const) {
  test(`tasks.labelled: ${words}`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words);
    assert.deepEqual(plan.inputs, [
      { name: 'flight budget', value: flight, from: 'answer' },
      { name: 'hotel budget', value: room, from: 'answer' },
    ]);
    assert.deepEqual(plan.missing, []);
  });
}

test('tasks.fallback: a separate flight amount can equal the hotel amount', async (t) => {
  const words = 'Flight budget now 180 EUR instead of 220 EUR. Hotel budget: 180 EUR.';
  const plan = await answer(t, 'flight budget', 'money', words, '180 EUR');
  assert.equal(plan.requests.length, 1);
  assert.doesNotMatch(plan.requests[0] ?? '', /hotel budget/i);
  assert.deepEqual(plan.inputs, [
    { name: 'flight budget', value: '180 EUR', from: 'answer' },
    { name: 'hotel budget', value: '180 EUR', from: 'answer' },
  ]);
  assert.deepEqual(plan.missing, []);
});

for (const phrase of ['not', 'not for the']) {
  test(`tasks.excluded: a parenthetical "${phrase}" leaves the remembered budget in doubt`, async (t) => {
    const words = `Flight budget: 180 EUR (${phrase} hotel budget)`;
    const plan = await answer(t, 'flight budget', 'money', words);
    assert.deepEqual(plan.inputs, [{ name: 'flight budget', value: '180 EUR', from: 'answer' }, hotel]);
    assert.deepEqual(plan.missing, []);
  });
}

for (const except of [
  'not flight budget',
  'not flight  budget',
  'not “flight-budget”',
  'not for the flight budget',
  'not for\nthe flight-budget',
  'not for the flight\nbudget',
  'not for\nthe flight\r\nbudget',
]) {
  test(`tasks.excluded: an unlabelled amount cannot fill the missing budget with "${except}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', `180 EUR, ${except}`);
    assert.deepEqual(plan.inputs, [hotel]);
    assert.deepEqual(plan.missing, ['flight budget']);
    const { task } = plan.result();
    assert.deepEqual(task['leftOpen'], plan.missing);
    assert.deepEqual(task['provenance'], { 'hotel budget': { from: 'memory', notSettled: true } });
    assert.deepEqual(plan.requests, []);
  });

  test(`tasks.excluded: the writer cannot assign an amount with "${except}"`, async (t) => {
    const words = `180 EUR instead of 220 EUR, ${except}`;
    const plan = await answer(t, 'flight budget', 'money', words, '180 EUR', false);
    assert.equal(plan.requests.length, 1);
    assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '180 EUR', from: 'answer' }]);
    assert.deepEqual(plan.missing, ['flight budget']);
    assert.doesNotMatch(plan.requests[0] ?? '', /flight budget/i);
  });
}

test('tasks.resumed: the result keeps the source, uncertainty and private labels of a memory', async (t) => {
  const plan = await answer(t, 'flight budget', 'money', '900 euros');
  const { task, labels } = plan.result();
  assert.deepEqual(task['provenance'], {
    'flight budget': { from: 'answer' },
    'hotel budget': { from: 'memory', notSettled: true },
  });
  assert.deepEqual(labels, {
    spaces: [],
    private: true,
    untrusted: false,
    privateSources: ['memory:personal'],
  });
});

for (const model of [false, true]) {
  test(`tasks.equal_missing: both labelled answers count via ${model ? 'model' : 'rules'}`, async (t) => {
    const amount = model ? 'now 180 EUR instead of 220 EUR' : '180 EUR';
    const words = `Flight budget: ${amount}. Hotel budget: ${amount}.`;
    const plan = await answer(t, 'flight budget', 'money', words, model ? '180 EUR' : undefined, false);
    assert.deepEqual(plan.inputs, [
      { name: 'flight budget', value: '180 EUR', from: 'answer' },
      { name: 'hotel budget', value: '180 EUR', from: 'answer' },
    ]);
    assert.deepEqual(plan.missing, []);
    assert.equal(plan.requests.length, model ? 1 : 0);
  });
}

for (const [name, type, words] of [
  ['flight budget', 'money', 'Hotel budget: EUR 180, or USD 220.'],
  ['flight budget', 'money', 'Hotel budget: 180,\nor 220 EUR.'],
  ['flight budget', 'money', 'Hotel budget: neither EUR 180 nor EUR 220.'],
  ['flight budget', 'money', 'Hotel budget: neither 180, 200, nor 220 EUR.'],
  ['flight budget', 'money', 'Hotel budget: EUR 180, EUR 200, or EUR 220.'],
  ['flight budget', 'money', 'Hotel budget: 180, 200 or 220 EUR.'],
  ['passengers', 'number', '2, 3, or 4 passengers'],
  ['passengers', 'number', '2, 3, 4 or 5 passengers'],
  ['passengers', 'number', '2 or 3 passengers'],
  ['passengers', 'number', '2, or 3 passengers'],
  ['passengers', 'number', 'Hotel budget: not EUR 180.'],
  ['passengers', 'number', 'not 2 passengers'],
] as const) {
  test(`tasks.groups: no assignment from "${words}"`, async (t) => {
    const plan = await answer(t, name, type, words, '2', false);
    assert.deepEqual(plan.inputs, []);
    assert.deepEqual(plan.missing, [name, 'hotel budget']);
    const { task } = plan.result();
    assert.deepEqual(task['leftOpen'], plan.missing);
    assert.deepEqual(task['provenance'], {});
    assert.deepEqual(plan.requests, []);
  });
}

for (const [words, proposal, field, accepted] of [
  ['Hotel budget: 180 instead of 220 EUR.', '180', 'hotel budget', true],
  ['Hotel budget: 180 instead of 220 EUR.', '220 EUR', 'hotel budget', false],
  ['Hotel budget: 180 EUR instead of 220 EUR.', '220 EUR', 'hotel budget', false],
  ['Hotel budget: EUR 180 rather than USD 220.', 'USD 220', 'hotel budget', false],
  ['2 passengers instead of 3 passengers', '2', 'passengers', true],
  ['2 passengers instead of 3 passengers', '3', 'passengers', false],
  ['2 instead of 3 passengers', '2', 'passengers', true],
  ['Passengers: 2 instead of 3', '2', 'passengers', true],
  ['Passengers: 2 instead of 3', '3', 'passengers', false],
  ['12 passengers instead of 2 passengers', '2', 'passengers', false],
] as const) {
  test(`tasks.groups: writer offers "${proposal}" for "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, proposal, false);
    assert.deepEqual(plan.inputs, accepted ? [{ name: field, value: proposal, from: 'answer' }] : []);
    assert.deepEqual(
      plan.missing,
      ['passengers', 'hotel budget'].filter((n) => !accepted || n !== field),
    );
    const { task } = plan.result();
    assert.deepEqual(task['leftOpen'], plan.missing);
    assert.deepEqual(task['provenance'], accepted ? { [field]: { from: 'answer' } } : {});
    assert.equal(plan.requests.length, 1);
    assert.ok(plan.requests[0]?.includes(`<names>\n${field}\n</names>`));
  });
}

test('tasks.groups: a separate count survives a refusal of the disputed budget', async (t) => {
  const plan = await answer(t, 'passengers', 'number', 'Hotel budget: not EUR 180. 2 passengers.');
  assert.deepEqual(plan.inputs, [{ name: 'passengers', value: '2', from: 'answer' }, hotel]);
  const { task } = plan.result();
  assert.deepEqual(task['leftOpen'], []);
  assert.deepEqual(task['provenance'], {
    passengers: { from: 'answer' },
    'hotel budget': { from: 'memory', notSettled: true },
  });
  assert.deepEqual(plan.requests, []);
});

test('tasks.groups: a separate amount survives ambiguous passenger counts', async (t) => {
  const plan = await answer(t, 'passengers', 'number', '2 or 3 passengers, EUR 180.', undefined, false);
  assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '180 EUR', from: 'answer' }]);
  assert.deepEqual(plan.result().task['leftOpen'], ['passengers']);
  assert.deepEqual(plan.requests, []);
});

for (const remembered of [false, true]) {
  test(`tasks.groups: a replacement stays with the hotel (memory ${remembered})`, async (t) => {
    const words = 'Hotel budget: not EUR 180, EUR 200 please.';
    const plan = await answer(t, 'flight budget', 'money', words, 'EUR 180', remembered);
    assert.deepEqual(plan.inputs, [{ name: 'hotel budget', value: '200 EUR', from: 'answer' }]);
    assert.deepEqual(plan.missing, ['flight budget']);
    const { task } = plan.result();
    assert.deepEqual(task['inputs'], { 'hotel budget': '200 EUR' });
    assert.deepEqual(task['leftOpen'], plan.missing);
    assert.deepEqual(task['provenance'], { 'hotel budget': { from: 'answer' } });
    assert.deepEqual(plan.requests, []);
  });
}

function checkCorrection(plan: Awaited<ReturnType<typeof answer>>, proposal: string | null) {
  const accepted = proposal === '180 EUR';
  const room = accepted ? { name: 'hotel budget', value: proposal, from: 'answer' } : hotel;
  assert.deepEqual(plan.inputs, [{ name: 'passengers', value: '2', from: 'answer' }, room]);
  assert.deepEqual(plan.missing, []);
  const { task, labels } = plan.result();
  assert.deepEqual(task['inputs'], { passengers: '2', 'hotel budget': room.value });
  assert.deepEqual(task['leftOpen'], []);
  assert.deepEqual(task['provenance'], {
    passengers: { from: 'answer' },
    'hotel budget': accepted ? { from: 'answer' } : { from: 'memory', notSettled: true },
  });
  assert.equal(labels['private'], !accepted);
  assert.deepEqual(labels['privateSources'], accepted ? [] : ['memory:personal']);
  assert.equal(plan.requests.length, 1);
  assert.match(plan.requests[0] ?? '', /<names>\nhotel budget\n<\/names>/);
}

for (const proposal of ['180 EUR', '150 EUR', '180']) {
  test(`tasks.groups: writer offers "${proposal}" for a disputed hotel correction`, async (t) => {
    const words = '2 passengers. Hotel budget: 180 EUR instead of 150 EUR.';
    const plan = await answer(t, 'passengers', 'number', words, proposal);
    checkCorrection(plan, proposal);
  });
}

for (const proposal of ['150 EUR', '180', null, '180 EUR']) {
  test(`tasks.ownership: a repeated value before a correction, writer offers ${proposal}`, async (t) => {
    const words = '150 euros? 2 passengers. Hotel budget: 180 EUR instead of 150 EUR.';
    const plan = await answer(t, 'passengers', 'number', words, { 'hotel budget': proposal });
    checkCorrection(plan, proposal);
  });
}

function checkReply(
  plan: Awaited<ReturnType<typeof answer>>,
  values: Record<string, string>,
  missing: string[],
) {
  const inputs = Object.entries(values).map(([name, value]) => ({ name, value, from: 'answer' }));
  assert.deepEqual(plan.inputs, inputs);
  assert.deepEqual(plan.missing, missing);
  const { task, labels } = plan.result();
  assert.deepEqual(task['inputs'], values);
  assert.deepEqual(task['leftOpen'], missing);
  assert.deepEqual(task['provenance'], Object.fromEntries(inputs.map((i) => [i.name, { from: 'answer' }])));
  assert.equal(labels['private'], false);
  assert.deepEqual(labels['privateSources'], []);
}

for (const remembered of [false, true]) {
  test(`tasks.ownership: labelled replacement after refusal (memory ${remembered})`, async (t) => {
    const words = 'Hotel budget: not EUR 180, EUR 200 instead.';
    const plan = await answer(t, 'flight budget', 'money', words, 'EUR 180', remembered);
    checkReply(plan, { 'hotel budget': '200 EUR' }, ['flight budget']);
    assert.deepEqual(plan.requests, []);
  });
}

const bothMissing = ['passengers', 'hotel budget'];
for (const words of [
  'Passengers:2 or 3',
  'Passengers: 2 or 3',
  'Hotel budget:180 or 220 EUR',
  'Hotel budget: 180 or 220 EUR',
  'Passengers:12:30',
  'At 12:30 or 14:30',
]) {
  test(`tasks.ownership: no definite value in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '2', false);
    checkReply(plan, {}, bothMissing);
    assert.deepEqual(plan.requests, []);
  });
}

const countCorrection = 'Passengers — 2 instead of 3';
for (const response of [
  { 'hotel budget': '2' },
  { 'hotel budget': '2', passengers: null },
  { passengers: '2', 'hotel budget': '2' },
  { 'hotel budget': '2', passengers: '2' },
  { passengers: '2' },
] as const) {
  test(`tasks.ownership: a count correction with writer reply ${JSON.stringify(response)}`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', countCorrection, response, false);
    // The provider checks the whole schema and may retry an answer with an extra key.
    if ('hotel budget' in response) checkReply(plan, {}, bothMissing);
    else checkReply(plan, { passengers: '2' }, ['hotel budget']);
    assert.ok(plan.requests.length > 0);
    for (const request of plan.requests) assert.match(request, /<names>\npassengers\n<\/names>/);
  });
}

for (const response of [
  { 'hotel budget': '2', passengers: '2' },
  { passengers: '2', 'hotel budget': '2' },
]) {
  test(`tasks.ownership: two corrections with fields ${Object.keys(response).join(', ')}`, async (t) => {
    const words = `${countCorrection}. Hotel budget: 180 EUR instead of 150 EUR.`;
    const plan = await answer(t, 'passengers', 'number', words, response, false);
    checkReply(plan, { passengers: '2' }, ['hotel budget']);
    assert.equal(plan.requests.length, 1);
    assert.match(plan.requests[0] ?? '', /<names>\npassengers\nhotel budget\n<\/names>/);
  });
}

for (const words of ['Passengers: 2, 180 EUR or 220 EUR', 'Passengers:2, 180 or 220 EUR']) {
  test(`tasks.ownership: a count beside two prices in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, undefined, false);
    checkReply(plan, { passengers: '2' }, ['hotel budget']);
    assert.deepEqual(plan.requests, []);
  });
}

function checkDispute(
  plan: Awaited<ReturnType<typeof answer>>,
  inputs: { name: string; value: string; from: string; isOpen?: boolean }[],
  missing: string[],
) {
  assert.deepEqual(plan.inputs, inputs);
  assert.deepEqual(plan.missing, missing);
  const { task, labels } = plan.result();
  assert.deepEqual(task['inputs'], Object.fromEntries(inputs.map((i) => [i.name, i.value])));
  assert.deepEqual(task['leftOpen'], missing);
  const sources = inputs.map(({ name, from, isOpen }) => [
    name,
    isOpen ? { from, notSettled: true } : { from },
  ]);
  assert.deepEqual(task['provenance'], Object.fromEntries(sources));
  assert.equal(labels['private'], true);
  assert.deepEqual(labels['privateSources'], ['memory:personal']);
}

const passengers = { name: 'passengers', value: '2', from: 'answer' };
for (const words of [
  '2 passengers. Hotel budget: 180 EUR or maybe 220 EUR.',
  '2 passengers. Hotel budget: 180, or\nperhaps EUR 220.',
  '150 euros? 2 passengers.',
  '2 passengers. 150 euros?',
  'Hotel budget: 150 euros? 2 passengers.',
]) {
  test(`tasks.uncertain: keep the hotel in doubt in ${JSON.stringify(words)}`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '180 EUR');
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.uncertain: a plain repetition confirms the disputed amount', async (t) => {
  const plan = await answer(t, 'passengers', 'number', '150 euros. 2 passengers.');
  checkReply(plan, { passengers: '2', 'hotel budget': '150 euros' }, []);
  assert.deepEqual(plan.requests, []);
});

for (const remembered of [false, 'passengers'] as const) {
  test(`tasks.uncertain: a count with a second possibility (memory ${remembered})`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', 'Passengers: 2 or maybe 3', '2', remembered);
    if (remembered) {
      const count = { name: 'passengers', value: 'five', from: 'memory', isOpen: true };
      checkDispute(plan, [count], ['hotel budget']);
    } else checkReply(plan, {}, bothMissing);
    assert.deepEqual(plan.requests, []);
  });
}

for (const remembered of [false, true]) {
  test(`tasks.uncertain: a wrapped refusal and replacement (memory ${remembered})`, async (t) => {
    const words = 'Hotel budget:\nnot EUR 180, EUR 200 instead.';
    const plan = await answer(t, 'flight budget', 'money', words, 'EUR 180', remembered);
    checkReply(plan, { 'hotel budget': '200 EUR' }, ['flight budget']);
    assert.deepEqual(plan.requests, []);
  });

  for (const proposal of ['180 EUR', '150 EUR']) {
    test(`tasks.uncertain: wrapped correction, writer ${proposal} (memory ${remembered})`, async (t) => {
      const words = 'Hotel budget:\nnow 180 EUR instead of 150 EUR.';
      const plan = await answer(t, 'flight budget', 'money', words, proposal, remembered);
      if (proposal === '180 EUR') checkReply(plan, { 'hotel budget': proposal }, ['flight budget']);
      else if (remembered) checkDispute(plan, [hotel], ['flight budget']);
      else checkReply(plan, {}, ['flight budget', 'hotel budget']);
      assert.equal(plan.requests.length, 1);
      assert.match(plan.requests[0] ?? '', /<names>\nhotel budget\n<\/names>/);
      assert.ok(plan.requests[0]?.includes(words.slice(0, -1)));
    });
  }
}

for (const words of [
  '2 passengers — 180 EUR',
  'two passengers – EUR 180',
  '2 passengers — 180 EUR or 220 EUR',
]) {
  test(`tasks.uncertain: a count noun before a dash in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '180 EUR', false);
    if (words.includes(' or ')) checkReply(plan, { passengers: '2' }, ['hotel budget']);
    else checkReply(plan, { passengers: '2', 'hotel budget': '180 EUR' }, []);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.scope: a question after the comma leaves the repeated amount private', async (t) => {
  const plan = await answer(t, 'passengers', 'number', '150 euros, right? 2 passengers.');
  checkDispute(plan, [passengers, hotel], []);
  assert.deepEqual(plan.requests, []);
});

test('tasks.scope: both alternatives belong to the passenger count', async (t) => {
  const plan = await answer(t, 'passengers', 'number', 'Passengers: 3, or maybe just 2', '2', false);
  checkReply(plan, {}, bothMissing);
  assert.deepEqual(plan.requests, []);
});

for (const proposal of ['180 EUR', '150 EUR']) {
  test(`tasks.scope: a punctuated correction belongs to the hotel, writer offers ${proposal}`, async (t) => {
    const words = 'Hotel budget:\nActually, 180 EUR instead of 150 EUR.';
    const plan = await answer(t, 'flight budget', 'money', words, proposal);
    if (proposal === '180 EUR') checkReply(plan, { 'hotel budget': proposal }, ['flight budget']);
    else checkDispute(plan, [hotel], ['flight budget']);
    assert.equal(plan.requests.length, 1);
    assert.match(plan.requests[0] ?? '', /<names>\nhotel budget\n<\/names>/);
    assert.ok(plan.requests[0]?.includes(words.slice(0, -1)));
  });
}

for (const words of [
  '2 passengers, 150 euros, stimmt das?',
  'Hotel budget: 150 euros, is that right？ 2 passengers.',
  '150 euros,\ncorrect? Passengers:2',
]) {
  test(`tasks.scope: only the amount under question stays private in ${JSON.stringify(words)}`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words);
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  'Passengers: 3, or maybe just 2, 180 EUR.',
  '180 EUR. Passengers: 3, or perhaps only 2',
  'Passengers: three, or possibly only two. Hotel budget:180 EUR.',
]) {
  test(`tasks.scope: an independent price survives the alternatives in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '2', false);
    checkReply(plan, { 'hotel budget': '180 EUR' }, ['passengers']);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.scope: a separate flight answer survives a wrapped hotel correction', async (t) => {
  const words = '900 EUR, Hotel budget —\nCorrection, 180 EUR instead of 150 EUR.';
  const plan = await answer(t, 'flight budget', 'money', words, '180 EUR');
  checkReply(plan, { 'flight budget': '900 EUR', 'hotel budget': '180 EUR' }, []);
  assert.equal(plan.requests.length, 1);
  assert.match(plan.requests[0] ?? '', /<names>\nhotel budget\n<\/names>/);
});

for (const words of [
  '150 euros, is that the total for 2 nights? 2 passengers.',
  '2 passengers, 150 euros, is that for 2 nights or 3?',
  'Hotel budget: 150 euros, would that cover two nights? Passengers: 2',
]) {
  test(`tasks.phrases: a number inside the question in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '150 euros');
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const remembered of [false, true]) {
  for (const proposal of ['900 EUR', '800 EUR', '900']) {
    test(`tasks.phrases: flight correction, writer ${proposal} (memory ${remembered})`, async (t) => {
      const words = 'Hotel budget: undecided\nFlights: 900 EUR instead of 800 EUR.';
      const plan = await answer(t, 'flight budget', 'money', words, proposal, remembered);
      const flight = { name: 'flight budget', value: '900 EUR', from: 'answer' };
      const accepted = proposal === '900 EUR';
      if (remembered) {
        checkDispute(plan, accepted ? [flight, hotel] : [hotel], accepted ? [] : [flight.name]);
      } else if (accepted) checkReply(plan, { 'flight budget': flight.value }, [hotel.name]);
      else checkReply(plan, {}, [flight.name, hotel.name]);
      assert.equal(plan.requests.length, 1);
      const request = plan.requests[0] ?? '';
      assert.match(request, /<names>\nflight budget\n<\/names>/);
      assert.match(request, /Flights: 900 EUR instead of 800 EUR/);
      assert.doesNotMatch(request, /hotel budget/iu);
    });
  }
}

for (const words of [
  'Passengers: 3, or if necessary, 2',
  'Passengers: 3, or, if necessary, 2',
  'Passengers: 3, or if necessary, 2, 180 EUR.',
]) {
  test(`tasks.phrases: a parenthetical in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '2', false);
    if (words.includes('EUR')) checkReply(plan, { 'hotel budget': '180 EUR' }, ['passengers']);
    else checkReply(plan, {}, bothMissing);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.phrases: alternatives leave a remembered count private', async (t) => {
  const words = 'Passengers: 3, or if necessary, 2';
  const plan = await answer(t, 'passengers', 'number', words, '2', 'passengers');
  const count = { name: 'passengers', value: 'five', from: 'memory', isOpen: true };
  checkDispute(plan, [count], ['hotel budget']);
  assert.deepEqual(plan.requests, []);
});

for (const question of ['What is the cancellation policy?', 'Does it cost 200 EUR?']) {
  test(`tasks.phrases: keep the count on the line before "${question}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', `Passengers: 2\n${question}`, '200 EUR', false);
    checkReply(plan, { passengers: '2' }, ['hotel budget']);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  '150 euros, does that include taxes and fees? 2 passengers.',
  'Passengers: 2 and 150 euros, does that include taxes and fees?',
  'Hotel budget: 150 euros, is that for 2 nights and 3 meals? Passengers: 2.',
  'Is the hotel budget 150 euros and does that include breakfast? 2 passengers.',
  'Is the hotel budget 150 euros and are taxes and fees included? Passengers: 2.',
  '2 passengers and is the hotel budget 150 euros and does that include breakfast?',
]) {
  test(`tasks.structure: keep the whole question in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '150 euros');
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const [words, field, evidence, replacement, old] of [
  [
    'Hotel budget:\nCorrection: 180 EUR instead of 150 EUR.',
    'hotel budget',
    'Hotel budget:\nCorrection: 180 EUR instead of 150 EUR',
    '180 EUR',
    '150 EUR',
  ],
  [
    'Hotel budget: undecided\nFlights (round trip): 900 EUR instead of 800 EUR.',
    'flight budget',
    'Flights (round trip): 900 EUR instead of 800 EUR.',
    '900 EUR',
    '800 EUR',
  ],
  [
    'Hotel budget:\nCorrection (per night): 180 EUR instead of 150 EUR.',
    'hotel budget',
    'Hotel budget:\nCorrection (per night): 180 EUR instead of 150 EUR',
    '180 EUR',
    '150 EUR',
  ],
  [
    'Hotel budget: undecided\nCorrection: Flights are 900 EUR instead of 800 EUR.',
    'flight budget',
    'Correction: Flights are 900 EUR instead of 800 EUR.',
    '900 EUR',
    '800 EUR',
  ],
] as const) {
  for (const offer of [replacement, old, replacement.split(' ')[0]]) {
    test(`tasks.structure: writer offers ${offer} for ${JSON.stringify(words)}`, async (t) => {
      const plan = await answer(t, 'flight budget', 'money', words, offer);
      assert.equal(plan.requests.length, 1);
      const request = plan.requests[0] ?? '';
      assert.equal(/<names>\n([^]*?)\n<\/names>/.exec(request)?.[1], field);
      assert.equal(/<owner_said>\n([^]*?)\n<\/owner_said>/.exec(request)?.[1], evidence);
      if (offer !== replacement) checkDispute(plan, [hotel], ['flight budget']);
      else if (field === 'hotel budget') checkReply(plan, { [field]: replacement }, ['flight budget']);
      else checkDispute(plan, [{ name: field, value: replacement, from: 'answer' }, hotel], []);
    });
  }
}

for (const words of [
  'Passengers: 3, or if it’s cheaper, 2',
  "Passengers: 3, or if it's cheaper, 2, 180 EUR.",
  'Hotel budget: 180 EUR. Passengers: 3, or, if we’re short-handed, 2',
  'Passengers: 3, or if it’s cheaper and available, 2, 180 EUR.',
  'Passengers: 3 or if it’s cheaper and available 2 and Hotel budget: 180 EUR.',
]) {
  test(`tasks.structure: a qualified alternative in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '2', false);
    if (words.includes('EUR')) checkReply(plan, { 'hotel budget': '180 EUR' }, ['passengers']);
    else checkReply(plan, {}, bothMissing);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  'Passengers: 3, or if it’s cheaper, 2',
  'Passengers: 3, or if it’s cheaper and available, 2',
]) {
  test(`tasks.structure: leave a disputed count private in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '2', 'passengers');
    const count = { name: 'passengers', value: 'five', from: 'memory', isOpen: true };
    checkDispute(plan, [count], ['hotel budget']);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  'Is the hotel budget 150 euros and flight budget 900 euros?',
  'Are flight budget 900 euros and hotel budget 150 euros？',
  'Is the hotel budget 150 euros, flight budget 900 euros?',
  'Could the hotel budget be 150 euros and flight budget 900 EUR instead of 800 EUR?',
  "Isn't the hotel budget 150 euros and flight budget 900 euros?",
  'Aren’t flight budget 900 euros and hotel budget 150 euros?',
  'Wouldn’t the hotel budget be 150 euros, flight budget 900 euros?',
]) {
  test(`tasks.boundary: a question covers both budgets in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, '900 EUR');
    checkDispute(plan, [hotel], ['flight budget']);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  'Passengers: 2, would a budget of 150 euros work?',
  'We need 2 passengers and is the hotel budget 150 euros?',
  'Please book for two passengers and could the hotel budget be 150 euros?',
  'We need 2 passengers, is the hotel budget 150 euros?',
  'We need 2 passengers, is 150 euros the hotel budget?',
  'We need two passengers, wouldn’t 150 euros cover the hotel budget?',
]) {
  test(`tasks.boundary: preserve an answer before a question in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '150 euros');
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const heading of [
  'Correction (for flights):',
  'Update (flights):',
  'Actually (for the flight):',
  'Correction: Flights are',
  'Update: The flight will cost',
]) {
  for (const offer of ['900 EUR', '800 EUR', '900']) {
    test(`tasks.boundary: ${heading} gives the writer only flight evidence for ${offer}`, async (t) => {
      const evidence = `${heading} 900 EUR instead of 800 EUR.`;
      const plan = await answer(t, 'flight budget', 'money', `Hotel budget:\n${evidence}`, offer);
      const flight = { name: 'flight budget', value: '900 EUR', from: 'answer' };
      if (offer === flight.value) checkDispute(plan, [flight, hotel], []);
      else checkDispute(plan, [hotel], [flight.name]);
      assert.equal(plan.requests.length, 1);
      const request = plan.requests[0] ?? '';
      assert.equal(/<names>\n([^]*?)\n<\/names>/.exec(request)?.[1], flight.name);
      assert.equal(/<owner_said>\n([^]*?)\n<\/owner_said>/.exec(request)?.[1], evidence);
    });
  }
}

for (const words of [
  'Hotel budget: 180 EUR or less and flight budget is 900 EUR.',
  'Flight budget is 900 EUR or lower and the hotel budget is 180 EUR.',
]) {
  test(`tasks.boundary: preserve both labelled prices in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words);
    checkReply(plan, { 'flight budget': '900 EUR', 'hotel budget': '180 EUR' }, []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  'Hotel budget: 180 EUR or less and book for 2 passengers.',
  'Hotel budget: 180 EUR or lower and we need two passengers.',
  'Hotel budget: 180 EUR or less and reserve seats for 2 passengers.',
]) {
  test(`tasks.boundary: separate a bound from a count in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '2', false);
    checkReply(plan, { passengers: '2', 'hotel budget': '180 EUR' }, []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  'Hotel budget: 150 euros, are 2 nights included in that? Passengers: 2.',
  'Hotel budget: 150 euros, did you mean for 2 nights? Passengers: 2.',
  'Hotel budget: 150 euros, did you mean for 2 passengers? Passengers: 2.',
  'Hotel budget: 150 euros, would that cover 3 days? Passengers: 2.',
  '150 euros, could you include 2 meals? Passengers: 2.',
]) {
  test(`tasks.subject: keep the price in the question in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '150 euros');
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const [correction, field, replacement, old] of [
  [
    'Correction: Hotel excluding flights is 180 EUR instead of 150 EUR.',
    'hotel budget',
    '180 EUR',
    '150 EUR',
  ],
  ['Correction: 900 EUR instead of 800 EUR for flights.', 'flight budget', '900 EUR', '800 EUR'],
  [
    'Correction: Not for the hotel but for flights: 900 EUR instead of 800 EUR.',
    'flight budget',
    '900 EUR',
    '800 EUR',
  ],
  ['Update: Flights without hotel are 900 EUR instead of 800 EUR.', 'flight budget', '900 EUR', '800 EUR'],
  ['Update: 180 EUR instead of 150 EUR for the hotel.', 'hotel budget', '180 EUR', '150 EUR'],
  ['Update: 180 EUR instead of 150 EUR not for flights.', 'hotel budget', '180 EUR', '150 EUR'],
] as const) {
  for (const offer of [replacement, old, replacement.split(' ')[0]]) {
    test(`tasks.subject: writer offers ${offer} for "${correction}"`, async (t) => {
      const words = `Hotel budget:\n${correction}`;
      const plan = await answer(t, 'flight budget', 'money', words, offer);
      const evidence = field === 'hotel budget' ? words.slice(0, -1) : correction;
      assert.equal(plan.requests.length, 1);
      const request = plan.requests[0] ?? '';
      assert.equal(/<names>\n([^]*?)\n<\/names>/.exec(request)?.[1], field);
      assert.equal(/<owner_said>\n([^]*?)\n<\/owner_said>/.exec(request)?.[1], evidence);
      if (offer !== replacement) checkDispute(plan, [hotel], ['flight budget']);
      else if (field === 'hotel budget') checkReply(plan, { [field]: replacement }, ['flight budget']);
      else checkDispute(plan, [{ name: field, value: replacement, from: 'answer' }, hotel], []);
    });
  }
}

for (const words of [
  'Hotel budget: 180 EUR or less and up to 900 EUR for the flight budget.',
  'Flight budget: 900 EUR or lower and at most 180 EUR for the hotel budget.',
]) {
  test(`tasks.subject: bind each limit to its own field in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words);
    checkReply(plan, { 'flight budget': '900 EUR', 'hotel budget': '180 EUR' }, []);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.subject: a repeated count noun still qualifies both alternatives', async (t) => {
  const words = 'Passengers: 3 or if cheaper and available 2 passengers.';
  const plan = await answer(t, 'passengers', 'number', words, '2', false);
  checkReply(plan, {}, bothMissing);
  assert.deepEqual(plan.requests, []);
});

test('tasks.subject: a trailing budget label applies to both qualified alternatives', async (t) => {
  const words = '180 EUR or, if needed and approved, 220 EUR for the hotel budget.';
  const plan = await answer(t, 'flight budget', 'money', words, '220 EUR');
  checkDispute(plan, [hotel], ['flight budget']);
  assert.deepEqual(plan.requests, []);
});

for (const words of [
  'Hotel budget: 150 euros, did you mean 150 euros per night? Passengers: 2.',
  'Hotel budget: 150 euros, did you mean 150 euros for both passengers? Passengers: 2.',
  'Hotel budget: 150 euros, would the hotel budget cover 180 euros? Passengers: 2.',
  'Passengers: 2, would 2 nights fit the hotel budget of 150 euros?',
  'Passengers: 2, would 2 nights and breakfast fit the hotel budget of 150 euros?',
  'Passengers: 2, could three nights cost 150 euros?',
]) {
  test(`tasks.followup: preserve only the passenger answer in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '150 euros');
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const words of [
  'Hotel budget: 180 EUR or, if needed and approved, up to 220 EUR.',
  'Hotel budget: 180 EUR or, if needed and approved, up to 220 EUR for 2 passengers.',
  '180 EUR or, if needed and approved, at most 220 EUR for the hotel budget.',
  'Hotel budget: 180 EUR or if needed and approved up to 220 EUR.',
]) {
  test(`tasks.followup: keep both qualified prices open in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, '220 EUR', false);
    checkReply(plan, {}, ['flight budget', 'hotel budget']);
    assert.deepEqual(plan.requests, []);
  });
}

for (const qualifier of ['2 passengers', 'both passengers']) {
  test(`tasks.followup: the price alternatives still compete for ${qualifier}`, async (t) => {
    const words = `Hotel budget: 180 EUR or, if needed and approved, up to 220 EUR for ${qualifier}.`;
    const plan = await answer(t, 'passengers', 'number', words, '220 EUR', false);
    checkReply(plan, {}, bothMissing);
    assert.deepEqual(plan.requests, []);
  });
}

for (const evidence of [
  'Correction: Not for the hotel — flights are 900 EUR instead of 800 EUR.',
  'Correction: Not for the hotel, but flights are 900 EUR instead of 800 EUR.',
]) {
  for (const offer of ['900 EUR', '800 EUR', '900']) {
    test(`tasks.followup: writer offers ${offer} for "${evidence}"`, async (t) => {
      const plan = await answer(t, 'flight budget', 'money', `Hotel budget:\n${evidence}`, offer, false);
      assert.equal(plan.requests.length, 1);
      const request = plan.requests[0] ?? '';
      assert.equal(/<names>\n([^]*?)\n<\/names>/.exec(request)?.[1], 'flight budget');
      assert.equal(/<owner_said>\n([^]*?)\n<\/owner_said>/.exec(request)?.[1], evidence);
      if (offer === '900 EUR') checkReply(plan, { 'flight budget': offer }, ['hotel budget']);
      else checkReply(plan, {}, ['flight budget', 'hotel budget']);
    });
  }
}

test('tasks.followup: a price in a sentence that asks about another is asked for again', async (t) => {
  const words = 'Flight budget: 900 euros, would 2 nights fit the hotel budget of 150 euros?';
  const plan = await answer(t, 'flight budget', 'money', words, '150 euros');
  checkDispute(plan, [hotel], ['flight budget']);
  assert.deepEqual(plan.requests, []);
});

for (const words of [
  'Hotel budget: 150 euros, did you mean for two nights and both passengers? Passengers: 2.',
  'Hotel budget: 150 euros, would that cover both passengers and breakfast? Passengers: 2.',
]) {
  test(`tasks.qualifiers: keep disputed memory private in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '150 euros');
    checkDispute(plan, [passengers, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

const prices = '180 EUR for both passengers or, if needed and approved, up to 220 EUR for both passengers';
for (const remembered of [false, true]) {
  test(`tasks.qualifiers: neither budget takes a competing price (memory ${remembered})`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', `Hotel budget: ${prices}.`, '220 EUR', remembered);
    if (remembered) checkDispute(plan, [hotel], ['flight budget']);
    else checkReply(plan, {}, ['flight budget', 'hotel budget']);
    assert.deepEqual(plan.requests, []);
  });
}

for (const who of ['2 passengers', 'the 2 passengers', 'our two passengers']) {
  const choice = `Hotel budget: 180 EUR for ${who} or, if needed and approved, up to 220 EUR for ${who}`;
  for (const remembered of [false, true]) {
    for (const [name, type] of [
      ['flight budget', 'money'],
      ['passengers', 'number'],
    ] as const) {
      test(`tasks.counted: prices for ${who} beside ${name} (memory ${remembered})`, async (t) => {
        const plan = await answer(t, name, type, `${choice}.`, '220 EUR', remembered);
        if (remembered) checkDispute(plan, [hotel], [name]);
        else checkReply(plan, {}, [name, 'hotel budget']);
        assert.deepEqual(plan.requests, []);
      });
    }
  }

  test(`tasks.counted: a separate passenger answer survives prices for ${who}`, async (t) => {
    const words = `${choice} and Passengers: 3.`;
    const plan = await answer(t, 'passengers', 'number', words, '220 EUR');
    checkDispute(plan, [{ name: 'passengers', value: '3', from: 'answer' }, hotel], []);
    assert.deepEqual(plan.requests, []);
  });
}

for (const who of ['all 3 passengers', 'all of our three passengers']) {
  test(`tasks.counted: leave both prices for ${who} open`, async (t) => {
    const words = `Hotel budget: 180 EUR for ${who} or up to 220 EUR.`;
    const plan = await answer(t, 'passengers', 'number', words, '220 EUR');
    checkDispute(plan, [hotel], ['passengers']);
    assert.deepEqual(plan.requests, []);
  });
}

for (const offers of [
  '180 EUR for the 2 passengers or up to 220',
  '180 EUR for the 2 passengers or up to 220 including taxes',
  '180 EUR for all three passengers or 220 excluding fees',
  '180 EUR for our two passengers or 220',
  '180 for the 2 passengers or, if needed and approved, up to 220 EUR',
]) {
  for (const remembered of [false, true]) {
    test(`tasks.sharedCurrency: leave "${offers}" open (memory ${remembered})`, async (t) => {
      const words = `Hotel budget: ${offers}. Passengers: 3.`;
      const plan = await answer(t, 'passengers', 'number', words, '180 EUR', remembered);
      if (remembered) checkDispute(plan, [{ name: 'passengers', value: '3', from: 'answer' }, hotel], []);
      else checkReply(plan, { passengers: '3' }, ['hotel budget']);
      assert.deepEqual(plan.requests, []);
    });
  }
}

for (const counts of ['the 2 passengers or 3 passengers', 'all 2 passengers or up to 3 passengers']) {
  test(`tasks.counted: a choice of ${counts} leaves a single price`, async (t) => {
    const words = `Hotel budget: 180 EUR for ${counts}.`;
    const plan = await answer(t, 'passengers', 'number', words, undefined, false);
    checkReply(plan, { 'hotel budget': '180 EUR' }, ['passengers']);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.qualifiers: keep the independent flight amount after a qualified choice', async (t) => {
  const words = `Hotel budget: ${prices} and Flight budget: 900 EUR.`;
  const plan = await answer(t, 'flight budget', 'money', words, '220 EUR');
  checkDispute(plan, [{ name: 'flight budget', value: '900 EUR', from: 'answer' }, hotel], []);
  assert.deepEqual(plan.requests, []);
});

for (const subject of ['flights', '2 flights', 'the 2 flights', 'those 2 flights', 'all 3 flights']) {
  const label = subject === 'flights' ? 'flight' : subject;
  const evidence = `Correction: 900 EUR instead of 800 EUR, for ${subject} only.`;
  const words = `Hotel budget:\n${evidence}`;
  for (const remembered of [false, true]) {
    for (const offer of ['900 EUR', '800 EUR', '900']) {
      test(`tasks.qualifiers: ${label} correction offers ${offer} (memory ${remembered})`, async (t) => {
        const plan = await answer(t, 'flight budget', 'money', words, offer, remembered);
        assert.equal(plan.requests.length, 1);
        const request = plan.requests[0] ?? '';
        assert.equal(/<names>\n([^]*?)\n<\/names>/.exec(request)?.[1], 'flight budget');
        assert.equal(/<owner_said>\n([^]*?)\n<\/owner_said>/.exec(request)?.[1], evidence);
        if (offer === '900 EUR') {
          const flight = { name: 'flight budget', value: offer, from: 'answer' };
          if (remembered) checkDispute(plan, [flight, hotel], []);
          else checkReply(plan, { 'flight budget': offer }, ['hotel budget']);
        } else if (remembered) checkDispute(plan, [hotel], ['flight budget']);
        else checkReply(plan, {}, ['flight budget', 'hotel budget']);
      });
    }
  }
}

test('tasks.qualifiers: a price in a sentence that asks something stays open', async (t) => {
  const words = 'Hotel budget: 180 EUR, how many passengers can we take?';
  const plan = await answer(t, 'passengers', 'number', words, '180 EUR');
  checkDispute(plan, [hotel], ['passengers']);
  assert.deepEqual(plan.requests, []);
});

test('tasks.qualifiers: a separate flight amount does not take the hotel correction', async (t) => {
  const evidence = 'Hotel budget:\nCorrection: 180 EUR instead of 150 EUR';
  const words = `${evidence}, for the flight budget 900 EUR.`;
  const plan = await answer(t, 'flight budget', 'money', words, '180 EUR');
  checkReply(plan, { 'flight budget': '900 EUR', 'hotel budget': '180 EUR' }, []);
  assert.equal(plan.requests.length, 1);
  const request = plan.requests[0] ?? '';
  assert.equal(/<names>\n([^]*?)\n<\/names>/.exec(request)?.[1], 'hotel budget');
  assert.equal(/<owner_said>\n([^]*?)\n<\/owner_said>/.exec(request)?.[1], evidence);
});

for (const words of [
  'Hotel budget: 180 EUR for a room by the sea or else 220 EUR with breakfast.',
  'Hotel budget: 180 EUR (each of the 2 passengers) or 220 EUR (all in).',
  'Hotel budget: 180 EUR when we share – or 220 EUR.',
]) {
  test(`tasks.open: two prices with an "or" between them stay open in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, '220 EUR', false);
    checkReply(plan, {}, ['flight budget', 'hotel budget']);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.open: a question on the next line leaves the price before it open', async (t) => {
  const words = 'Passengers: 2\nHotel budget: 150 euros\nis that right?';
  const plan = await answer(t, 'passengers', 'number', words, '150 euros');
  checkDispute(plan, [passengers, hotel], []);
  assert.deepEqual(plan.requests, []);
});

for (const words of [
  '180 EUR 220 EUR.',
  '180-220 EUR.',
  '180 to 220 EUR.',
  'between 180 and 220 EUR.',
  '180 EUR, maybe 220 EUR.',
  '180 EUR, 220 EUR at most.',
  '180 EUR / 220 EUR.',
  '180 EUR (220 EUR with breakfast).',
  '180 EUR and 220 EUR.',
  '180 EUR vs 220 EUR.',
  '180 EUR, no, 220 EUR.',
  '180 EUR. Or 220 EUR.',
  '180 EUR. Hmm, 220 EUR.',
  '180 EUR. Ben says 220 EUR.',
])
  test(`tasks.rival: a second price without a label settles neither budget in "Hotel budget: ${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', `Hotel budget: ${words}`, '999 EUR', false);
    assert.deepEqual(plan.inputs, []);
    assert.deepEqual(plan.missing, ['flight budget', 'hotel budget']);
    assert.deepEqual(plan.requests, []);
  });

for (const [words, flight, room] of [
  ['Flight budget: 300 EUR, hotel budget: 180 EUR.', '300 EUR', '180 EUR'],
  ['300 EUR. Hotel budget: 180 EUR.', '300 EUR', '180 EUR'],
  ['Hotel budget: 180 EUR. 300 EUR for the flight.', '300 EUR', '180 EUR'],
  ['Hotel budget: 180 EUR per night for 2 nights.', undefined, '180 EUR per night'],
  ['Hotel budget: 180 EUR, so 180 EUR.', undefined, '180 EUR'],
] as const)
  test(`tasks.rival: each price has its own question in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, undefined, false);
    const value = (name: string) => plan.inputs.find((i) => i.name === name)?.value;
    assert.deepEqual([value('flight budget'), value('hotel budget')], [flight, room]);
  });

for (const words of ['180 EUR for the hotel.', 'The hotel is 180 EUR.', 'Hotel 180 EUR.'])
  test(`tasks.rival: a price that is for the hotel settles no flight in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, '999 EUR', false);
    assert.ok(plan.missing.includes('flight budget'));
    assert.deepEqual(plan.requests, []);
  });

test('tasks.script: words in another script settle nothing between two prices, and nothing breaks', async (t) => {
  for (const words of [
    '予算は180 EURか220 EUR',
    'ميزانية 180 EUR أو 220 EUR',
    'бюджет 180 EUR, нет 220 EUR',
    '🏨 180 / 220 EUR',
  ]) {
    const plan = await answer(t, 'flight budget', 'money', words, undefined, false);
    assert.deepEqual([plan.inputs, plan.missing], [[], ['flight budget', 'hotel budget']], words);
  }
});

for (const words of [
  'Hotel 180 EUR, flight 320 EUR',
  'Flight 320 EUR and hotel 180 EUR.',
  '180 EUR for the hotel, 320 EUR for the flight.',
  'Hotel 180 EUR\nFlight 320 EUR',
])
  test(`tasks.pairs: each price settles the budget that it stands beside in "${words}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, '999 EUR', false, [], []);
    checkReply(plan, { 'flight budget': '320 EUR', 'hotel budget': '180 EUR' }, []);
    assert.deepEqual(plan.requests, []);
  });

for (const words of [
  'Hotel 180 EUR, flight 320 EUR?',
  'Hotel 180 EUR or flight 320 EUR',
  'Hotel 180 EUR, flight 320 EUR, hotel 200 EUR',
  'Hotel 180 EUR, 320 EUR',
  'The hotel was 180 EUR, the flight 320 EUR',
])
  test(`tasks.pairs: nothing is settled by "${words.replace('\n', ' ')}"`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, undefined, false, [], [{}, {}]);
    checkReply(plan, {}, ['flight budget', 'hotel budget']);
  });

for (const words of [
  'The flight was 220 EUR',
  '200 EUR is not enough',
  '200 EUR isn’t enough',
  'I paid 400 EUR last time',
  'Our best rate is 240 EUR',
  '---------- Forwarded message ----------\nFrom: Ben\n\nOur best rate is 240 EUR',
  'Ben wrote:\n240 EUR is fine',
  '> 240 EUR',
  '> Our offer, 320 EUR',
  '> The usual, as always\n> and that is 320 EUR',
  '400 EUR is too much',
  '400 EUR is too much this time',
  'Now 400 EUR is too much',
  'Their offer is 400 EUR',
])
  test(`tasks.told: a price that is only told of settles no budget: ${words.replaceAll('\n', ' ')}`, async (t) => {
    const plan = await answer(t, 'flight budget', 'money', words, '220 EUR', 'flight', [], [{}, {}]);
    assert.deepEqual(plan.missing, [HOTEL]);
  });

for (const [words, value] of [
  ['I paid 400 EUR last time, now 250 EUR.', '250 EUR'],
  ['I paid 400 EUR last time, 250 EUR is fine', '250 EUR'],
  ['Their rate is 240 EUR, I take that', '240 EUR'],
  ['I was thinking 200 EUR.', '200 EUR'],
  ['200 EUR is enough.', '200 EUR'],
  ['It can cost 200 EUR.', '200 EUR'],
] as const)
  test(`tasks.told: what is wanted beside it still counts: ${words}`, async (t) => {
    const gives = { [HOTEL]: { is: 'gives', value } };
    const plan = await answer(t, 'flight budget', 'money', words, undefined, 'flight', [], [gives, gives]);
    assert.equal(plan.inputs.find((i) => i.name === HOTEL)?.value, value);
    assert.equal(plan.requests.length, 2);
  });

for (const [type, words, value] of [
  ['date', 'Not January 12', undefined],
  ['date', 'I can’t do January 12', undefined],
  ['date', 'Anything but January 12', undefined],
  ['date', 'Not January 12, January 14', '2027-01-14'],
  ['date', 'January 14 instead of January 12', '2027-01-14'],
  ['person', 'Not with Ben', undefined],
  ['person', 'Not with Ben, with Mira', 'Mira'],
  ['place', 'Not in Lisbon', undefined],
] as const)
  test(`tasks.refused: a ${type} that is refused is no answer: ${words}`, async (t) => {
    const refused = { date: '2027-01-12', person: 'Ben', place: 'Lisbon' }[type];
    const plan = await answer(t, 'wanted', type, words, refused, 'hotel');
    assert.equal(plan.inputs.find((i) => i.name === 'wanted')?.value, value);
  });

test('tasks.prices: a refusal needs no confirmation, quoted prices never reach either reader', async (t) => {
  const no = { [HOTEL]: { is: 'refuses', value: '400 EUR' } };
  const refused = await answer(
    t,
    'flight budget',
    'money',
    '400 EUR is too much this time.',
    undefined,
    'flight',
    [],
    [no, no],
  );
  assert.deepEqual(refused.reviewed, { values: [], maybe: [], refused: [HOTEL] });
  const decline = { [HOTEL]: { is: 'refuses', value: null } };
  const withoutPrice = await answer(
    t,
    'flight budget',
    'money',
    'Leave the hotel budget open.',
    undefined,
    'flight',
    [],
    [decline, decline],
  );
  assert.deepEqual(withoutPrice.reviewed, { values: [], maybe: [], refused: [HOTEL] });
  assert.equal(withoutPrice.requests.length, 2);
  for (const words of ['> Our offer, 320 EUR', 'Ben wrote:\n400 EUR', '> Yes']) {
    const ignored = await answer(t, 'flight budget', 'money', words, undefined, 'flight', [], [no, no]);
    assert.deepEqual(ignored.requests, []);
    assert.deepEqual(ignored.reviewed?.values, []);
  }
});

test('tasks.prices: a swap, a missing answer and a partial amount never settle a budget', async (t) => {
  const flight = 'flight budget';
  const gives = (value: string) => ({ is: 'gives', value });
  const one = { [HOTEL]: gives('180 EUR'), [flight]: gives('320 EUR') };
  for (const two of [{ [HOTEL]: gives('320 EUR'), [flight]: gives('180 EUR') }, {}]) {
    const a = await answer(
      t,
      flight,
      'money',
      'I can spend 180 EUR on the hotel and 320 EUR on the flight',
      undefined,
      false,
      [],
      [one, two],
    );
    assert.deepEqual(a.reviewed?.values, []);
    assert.equal(a.requests.length, 2);
    assert.equal(a.requests[0], a.requests[1]);
  }
  for (const value of ['40 EUR', '400 USD', '400']) {
    const wrong = { [HOTEL]: gives(value) };
    const a = await answer(
      t,
      flight,
      'money',
      'Their offer is 400 EUR',
      undefined,
      'flight',
      [],
      [wrong, wrong],
    );
    assert.deepEqual(a.reviewed, { values: [], maybe: [], refused: [] });
  }
});

test('tasks.prices: ask only about the budget still in doubt', async (t) => {
  const flight = 'flight budget';
  const reading = { [flight]: { is: 'refuses', value: null }, [HOTEL]: { is: 'other', value: '180 EUR' } };
  const a = await answer(
    t,
    flight,
    'money',
    'Leave out the flight. The hotel was 180 EUR.',
    undefined,
    false,
    [],
    [reading, reading],
  );
  const result = a.reviewed ?? assert.fail();
  assert.deepEqual(result.refused, [flight]);
  assert.equal(
    questionFor({ title: 'Trip', inputs: [] }, a.missing, a.inputs, result.maybe, result.refused),
    'Is 180 EUR your hotel budget?',
  );
});

test('audit.step: both budget calls belong to the tool step', async (t) => {
  const a = await answer(
    t,
    'flight budget',
    'money',
    'I can pay 120 EUR',
    undefined,
    'flight',
    [],
    [{ [HOTEL]: { is: 'gives', value: '120 EUR' } }, { [HOTEL]: { is: 'other', value: '120 EUR' } }],
  );
  assert.deepEqual(a.steps, Array(2).fill({ runId: 'run', stepId: 'step' }));
  assert.deepEqual(a.reviewed?.values, []);
});
test('audit.one: one bare price still needs a choice between two missing budgets', async (t) => {
  const a = await answer(t, 'flight budget', 'money', '120 EUR', undefined, false);
  assert.deepEqual(a.inputs, []);
  assert.deepEqual(a.missing, ['flight budget', HOTEL]);
  assert.deepEqual(a.requests, []);
});

test('audit.one: two readers cannot spend one unlabelled amount on two fields', async (t) => {
  const flight = 'flight budget';
  const gives = { is: 'gives', value: '120 EUR' };
  const a = await answer(
    t,
    flight,
    'money',
    'I can spend 120 EUR.',
    undefined,
    false,
    [],
    [
      { [HOTEL]: gives, [flight]: gives },
      { [flight]: gives, [HOTEL]: { is: 'gives', value: '120 eur' } },
    ],
  );
  assert.deepEqual(a.reviewed, { values: [], maybe: [], refused: [] });
});
test('audit.currency: the whole currency and period stay with the amount', async (t) => {
  const a = await answer(
    t,
    'flight budget',
    'money',
    'I can pay C$120 per night.',
    undefined,
    'flight',
    [],
    [
      { [HOTEL]: { is: 'gives', value: 'C$120 per night' } },
      { [HOTEL]: { is: 'gives', value: 'c$120 per night' } },
    ],
  );
  assert.deepEqual(a.reviewed?.values, [{ name: HOTEL, value: '120 CAD per night', from: 'answer' }]);
});
test('audit.correction: a named change replaces a past answer', async (t) => {
  const a = await answer(t, 'flight budget', 'money', 'Hotel budget 180 EUR', undefined, 'hotel', [], []);
  assert.equal(a.inputs.find((i) => i.name === HOTEL)?.value, '180 EUR');
});

for (const limit of ['run', 'automation', 'mandate']) {
  test('audit.exhausted: keep the ' + limit + ' refusal from the budget gate', async (t) => {
    await assert.rejects(
      answer(t, 'flight budget', 'money', 'I can pay 120 EUR', undefined, 'flight', [], [], limit),
      { code: 'out_of_budget', details: { limit } },
    );
  });
}
test('audit.units: an unknown sign or basis remains an open question', async (t) => {
  for (const words of ['Z$120', '120 EUR per']) {
    const a = await answer(
      t,
      'flight budget',
      'money',
      words,
      undefined,
      'flight',
      [],
      [{ [HOTEL]: { is: 'gives', value: words } }, { [HOTEL]: { is: 'gives', value: words.toLowerCase() } }],
    );
    assert.deepEqual(a.reviewed?.values, []);
    assert.deepEqual(a.missing, [HOTEL]);
  }
});

test('round2.14: a trailing currency code qualifies the dollar sign before its period', async (t) => {
  for (const code of ['CAD', 'AUD', 'NZD']) {
    const value = '$120 ' + code + ' per night';
    const reading = { [HOTEL]: { is: 'gives', value } };
    const a = await answer(
      t,
      'flight budget',
      'money',
      'I can pay ' + value + '.',
      undefined,
      'flight',
      [],
      [reading, reading],
    );
    assert.deepEqual(a.reviewed?.values, [
      { name: HOTEL, value: '120 ' + code + ' per night', from: 'answer' },
    ]);
  }
});
test('round2.16: even agreeing readers cannot use a quoted budget', async (t) => {
  for (const words of [
    'Sam said “Hotel budget 180 EUR.”',
    "Sam wrote 'Hotel budget 180 EUR.'",
    '“180 EUR”',
  ]) {
    const reading = { [HOTEL]: { is: 'gives', value: '180 EUR' } };
    const a = await answer(t, 'flight budget', 'money', words, undefined, 'flight', [], [reading, reading]);
    assert.deepEqual(a.reviewed?.values, []);
    assert.ok(a.requests.every((r) => !r.includes('180 EUR')));
  }
});
