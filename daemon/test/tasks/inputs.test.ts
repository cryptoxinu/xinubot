import assert from 'node:assert/strict';
import { test } from 'node:test';
import { standingOf } from '../../src/memory/now.ts';
import { PAUSE } from '../../src/memory/pauses.ts';
import { labelsOfInputs, resolveInputs } from '../../src/tasks/inputs/resolve.ts';
import { valueIn } from '../../src/tasks/inputs/values.ts';
import type { TaskInput } from '../../src/tasks/schema/types.ts';
import { type LedgerLab, ledgerLab } from '../support/memory-lab.ts';
import { decidesBy, proposal, teachDay } from '../support/teach-day.ts';

const w = { bot: 'primary', space: 'personal', threadId: 'thr_1', runId: 'run_1', at: 0 };
const input = (name: string, type: TaskInput['type'], more: Partial<TaskInput> = {}): TaskInput => ({
  ...{ name, type, required: true },
  ...more,
});

test('one-question: a value from memory is one that the owner said and that this bot may know', (t) => {
  const task = { title: 'Trip search', inputs: [input('home airport', 'airport')] };
  const base = { subject: 'owner', predicate: 'home airport', scope: 'space:personal', space: 'personal' };
  const found = (f?: Parameters<LedgerLab['keep']>[0]) => {
    const s = ledgerLab(t);
    if (f !== undefined) s.keep({ ...base, value: 'LIS', origin: 'owner', ...f });
    return s.store.readTx((r) => resolveInputs(r, task, w));
  };
  // Nothing there; known to another bot alone; sensitive; of another space; doubted; or said by somebody else.
  for (const f of [
    undefined,
    { knownTo: ['ada'] },
    { sensitive: true, knownTo: ['primary'] },
    { scope: 'space:work', space: 'work' },
    { unsure: true },
    { origin: 'agent' as const },
  ])
    assert.deepEqual(found(f), { inputs: [], missing: ['home airport'] }, JSON.stringify(f));

  const known = found({ knownTo: ['ada', 'primary'] });
  assert.deepEqual(known, {
    inputs: [{ name: 'home airport', value: 'LIS', from: 'memory' }],
    missing: [],
  });
  assert.deepEqual(labelsOfInputs(known.inputs, 'personal'), {
    ...{ spaces: [], private: true, untrusted: false, privateSources: ['memory:personal'] },
  });
  assert.equal(
    labelsOfInputs([{ name: 'place', value: 'Lisbon', from: 'message' }], 'personal').private,
    false,
  );
});

test('one-question: code reads what is said plainly, and gives nothing where it would have to guess', () => {
  const today = '2026-12-24' as Parameters<typeof valueIn>[2];
  const read = (i: TaskInput, words: string): string | null => valueIn(i, words, today);
  for (const [words, value] of [
    ['Lisbon, 12 to 19 March.', 'Lisbon'],
    ['a trip to lisbon', 'lisbon'],
    ['in New York on Friday', 'New York'],
    ['Dinner tonight', null],
    ['Please', null],
    ['', null],
  ] as const)
    assert.equal(read(input('place', 'place'), words), value, words);
  for (const [words, value] of [
    ['12 to 19 March', '2027-03-12 to 2027-03-19'],
    ['from 30 December to 2 January', '2026-12-30 to 2027-01-02'],
    ['some time in spring', null],
  ] as const)
    assert.equal(read(input('dates', 'days'), words), value, words);
});

test('one-question: a number of people is no budget, a day is neither, and each is read beside the others', () => {
  const today = '2026-12-24' as Parameters<typeof valueIn>[2];
  const [people, budget] = [input('passengers', 'number'), input('budget', 'money')];
  for (const [words, count, money] of [
    ['2 passengers under $900', '2', '900 USD'],
    ['12 to 19 March under 900 euros', null, '900 EUR'],
    ['12 to 19 March, 2 passengers, up to 1,200', '2', '1200'],
    ['2 passengers', '2', null],
    ['two passengers, 3 nights, 900 in total', '2', '900'],
    ['3 nights for 4 people', '4', null],
    ['under 900, 2 passengers', '2', '900'],
    ['$1,200.50 at most for 2', '2', '1200.50 USD'],
    ['900', '900', '900'],
    ['900.', '900', '900'],
    ['at 7 with 2 friends or 3 colleagues', null, null],
    ['the best one', null, null],
    ['One.', '1', null],
  ] as const)
    assert.deepEqual([valueIn(people, words, today), valueIn(budget, words, today)], [count, money], words);
});

test('one-question: a message that leaves it open is asked about, and nothing older answers for it', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Hotel search', when: 'Whenever I ask for a hotel' },
        sources: [{ label: 'Innfinder', name: null, site: null }],
        inputs: [{ name: 'budget', type: 'money', required: false, choices: [], assume: '500 euros' }],
      }),
    chat: decidesBy((words) => (words.startsWith('Whenever') ? { as: 'task' } : null)),
  });
  const tell = async (thread: string, words: string): Promise<unknown> => {
    assert.equal(await d.ask(thread, words), 'succeeded', d.lines.slice(-6).join(''));
    const plan = JSON.parse(
      d.rows('SELECT plan FROM task_runs ORDER BY rowid DESC LIMIT 1')[0]?.['plan'] as string,
    ) as { inputs: { value: string; from: string }[]; missing: string[] };
    return [plan.inputs.map((i) => [i.value, i.from]), plan.missing];
  };
  await d.ask(await d.thread(), 'Whenever I ask for a hotel, look at Innfinder, with 500 euros.');
  const thread = await d.thread();
  assert.deepEqual(await tell(thread, 'Hotel search, please.'), [[['500 euros', 'default']], []]);
  assert.deepEqual(await tell(thread, 'Hotel search for 800 euros.'), [[['800 EUR', 'message']], []]);
  assert.deepEqual(await tell(thread, 'Hotel search for 900 euros or 1,200 euros.'), [[], ['budget']]);
});

test('audit.latest: the last answer wins and a refused budget has no fallback', (t) => {
  const s = ledgerLab(t);
  const name = 'hotel budget';
  const task = { title: 'Stay', inputs: [input(name, 'money')] };
  const known = ['120 EUR', '180 EUR'].map((value) => ({ name, value, from: 'answer' as const }));
  assert.equal(s.store.readTx((r) => resolveInputs(r, task, w, known)).inputs[0]?.value, '180 EUR');
  assert.deepEqual(
    s.store.readTx((r) => resolveInputs(r, task, w, known, [name])),
    { inputs: [], missing: [name] },
  );
});

test('round2.16: a short quotation cannot set the initial budget but the words around it can', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        title: 'Hotel search',
        when: 'Whenever I ask for a hotel',
        sources: [{ label: 'Innfinder', name: null, site: null }],
        inputs: [{ name: 'budget', type: 'money', required: false, choices: [], assume: '500 euros' }],
      }),
    chat: decidesBy((words) => (words.startsWith('Whenever') ? { as: 'task' } : null)),
  });
  assert.equal(
    await d.ask(await d.thread(), 'Whenever I ask for a hotel, look at Innfinder, with 500 euros.'),
    'succeeded',
  );
  for (const [words, want] of [
    ['Sam said “Budget 120 EUR.”', ['500 euros']],
    ['Sam said “Budget 120 EUR.” My budget is 180 EUR.', ['180 EUR']],
  ] as const) {
    assert.equal(
      await d.ask(await d.thread(), 'Hotel search, please. ' + words),
      'succeeded',
      d.lines.slice(-6).join(''),
    );
    const [row] = d.rows('SELECT plan FROM task_runs ORDER BY rowid DESC LIMIT 1');
    const plan = JSON.parse(String(row?.['plan'])) as { inputs: { value: string }[] };
    assert.deepEqual(
      plan.inputs.map((i) => i.value),
      want,
    );
  }
});

test('pause.values: comparisons use the recorded dose and tasks still exclude sensitive rows', (t) => {
  const s = ledgerLab(t);
  const subject = 'owner';
  const predicate = 'medication/ramipril';
  const value = '5 mg daily';
  const at = Date.parse('2027-01-13T12:00Z');
  const today = '2027-01-13';
  s.clock.set(at - s.clock.now());
  const fact = { subject, predicate, value, space: 'personal', sensitive: true, alone: true as const };
  const row = s.keep({ ...fact, scope: 'space:personal' });
  s.keep({ ...fact, scope: 'bot:primary@personal' });
  s.store.tx((tx) =>
    s.ledger.audit(tx, {
      op: PAUSE,
      target: row.id,
      origin: 'owner',
      after: JSON.stringify({ at, from: today, until: '2027-01-15', source: 'msg_pause' }),
    }),
  );
  const current = s.store.readTx((r) => standingOf(r, { subject, key: predicate, today }));
  assert.deepEqual(
    current.map(({ f }) => f.value),
    [value, value],
  );
  const name = 'medication ramipril';
  const task = { title: 'Check', inputs: [input(name, 'text')] };
  assert.deepEqual(
    s.store.readTx((r) => resolveInputs(r, task, { ...w, at })),
    { inputs: [], missing: [name] },
  );
});
