import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ApprovalCard, JsonObject } from '@xinu/proto';
import { NOT_SAID, type Settles, isOver, item, namedIn, row, settledIn } from '../support/capture-lab.ts';
import { signed } from '../support/engine-start.ts';
import { until } from '../support/model-lab.ts';
import { type TeachDay, calls, decidesBy, proposal, says, teachDay } from '../support/teach-day.ts';
import { factsOf, fakeTool } from '../support/tool-start.ts';

// A task takes what the owner told before, and of two things that may not both hold the newest, with the doubt (R-644).

const airport = (value: string, before?: string): JsonObject =>
  item({
    ...{ predicate: 'home_airport', value },
    ...(before === undefined ? {} : { updates: row(before) }),
  });
const FINDS: Record<string, JsonObject> = {
  'My home airport is Porto': airport('Porto'),
  'My home airport is Lisbon': airport('Lisbon', 'Porto'),
  'I live in Porto': item({ predicate: 'lives_in', value: 'Porto' }),
  'I live in Bonn': item({ predicate: 'lives_in', value: 'Bonn', updates: row('Porto') }),
  'I might live in Porto': item({ predicate: 'lives_in', value: 'Porto', stance: 'guessed' }),
};
/** What the whole daemon does with a task once the owner has told of two places. */
async function day(t: TestContext, settles: Settles, news: 'same' | 'guess' | false = false) {
  const title = news ? 'Local news' : 'Flight search';
  const when = news ? 'Whenever I ask for local news' : 'Whenever I ask for a flight';
  const input = news ? { name: 'lives in', type: 'place' } : { name: 'home airport', type: 'airport' };
  const post = fakeTool(
    'post',
    { send: { effect: 'external_effect' } },
    {
      facts: () =>
        Promise.resolve(
          factsOf({ target: { to: 'the desk' }, payload: new TextEncoder().encode('Lisbon, 90 euros') }),
        ),
    },
  );
  const asked: string[] = [];
  const d = await teachDay(t, {
    tools: [post],
    writes: () =>
      proposal({
        title,
        when,
        sources: [{ label: 'Wayline', name: null, site: null }],
        inputs: [{ ...input, required: true, choices: [], assume: null }],
      }),
    reads(request) {
      const over = settledIn(request, settles);
      if (over instanceof Error) throw over;
      if (over !== null) return over;
      const said = /<owner_said>\n([^]*)\n<\/owner_said>/.exec(request)?.[1];
      if (said === undefined) return undefined;
      const found = Object.entries(FINDS).flatMap(([words, i]) => (said.includes(words) ? [i] : []));
      return { items: namedIn(request, found) };
    },
    chat: decidesBy(
      (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
      (seen) => {
        const all = seen.blocks.map((b) => b.text ?? '').join('\n');
        if (!all.includes(`${title}, please`)) return says('All right.');
        asked.push(all);
        return asked.length > 1 ? says('Booked.') : calls('post', { op: 'send', text: 'x' });
      },
    ),
  });
  const tell = async (words: string, thread?: string): Promise<void> => {
    assert.equal(await d.ask(thread ?? (await d.thread()), words), 'succeeded', tail(d));
    await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
  };
  const thread = await d.thread();
  if (news) {
    // Only the doubt itself should make the post wait for approval.
    d.store.tx((tx) =>
      signed(tx, { kind: 'bot_permission', key: 'primary.mode', value: 'run_everything', at: Date.now() }),
    );
    await tell(`${when}, look at Wayline for the place the owner lives in.`);
    const here = news === 'same' ? thread : undefined;
    await tell('I live in Porto.', here);
    await tell('My sister thinks I live in Bonn.', here);
    const [bonn] = d.rows("SELECT id FROM facts WHERE value = 'Bonn'");
    assert.ok(typeof bonn?.['id'] === 'string');
    await d.phone.change('POST', '/memory/forget', { refs: [bonn['id']], reason: '' });
    if (news === 'guess') await tell('I might live in Porto.', thread);
  } else {
    await tell(`${when}, look at Wayline, from my home airport.`);
    await tell('My home airport is Porto.');
    await tell('My home airport is Lisbon.');
  }
  assert.equal(await d.ask(thread, `${title}, please.`), 'needs_owner', tail(d));
  const [card] = d.rows("SELECT body FROM cards WHERE kind = 'approval' AND state = 'open'");
  assert.equal(post.ran.length, 0);
  const { rule } = JSON.parse(String(card?.['body'])) as ApprovalCard;
  assert.equal(await d.settled(await d.approve(), 'needs_owner'), 'succeeded', tail(d));
  assert.equal(post.ran.length, 1);
  return { note: asked[0] ?? '', rule };
}
const tail = (d: TeachDay): string => d.lines.slice(-8).join('');

test('tasks.guess: a guess in this thread leaves the restored place in doubt on the approval', async (t) => {
  const { note, rule } = await day(t, (_, words) => isOver(words), 'guess');
  assert.match(rule, /goes by Porto for "lives in".* not settled/);
  assert.match(note, /lives in: Porto \(from: memory; [^)]*not settled/);
});

test('tasks.forgotten: the same thread cannot supply a forgotten place or settle the old one', async (t) => {
  const { note, rule } = await day(t, (_, words) => isOver(words), 'same');
  assert.match(rule, /goes by Porto for "lives in".* not settled/);
  assert.match(note, /lives in: Porto \(from: memory; [^)]*not settled/);
});

test('tasks.unsettled: a task takes the newest of two airports, and its note and its card say that it is not settled', async (t) => {
  const { note, rule } = await day(t, NOT_SAID);
  assert.match(note, /home airport: Lisbon \(from: memory; [^)]*not settled/);
  assert.match(rule, /goes by Lisbon for "home airport".* not settled/);
});

test('tasks.settled: once the owner has said that the first is over, the task takes the other without a doubt', async (t) => {
  const { note, rule } = await day(t, (_, words) => isOver(words));
  assert.match(note, /home airport: Lisbon \(from: memory\)/);
  assert.doesNotMatch(rule, /not settled/);
});

/** The phone answers the question that code asked. The writer picks the first company if given the chance. */
async function answer(
  t: TestContext,
  name: string,
  type: string,
  text: string,
  fallback?: string | JsonObject,
  remembered: boolean | 'flight' | 'hotel' | 'passengers' = true,
  choices = type === 'choice' ? ['Hertz', 'Sixt'] : [],
) {
  const requests: string[] = [];
  const counts = remembered === 'passengers';
  const [older, newer] = counts ? (['four', 'five'] as const) : (['120 euros', '150 euros'] as const);
  const predicate = counts ? 'passengers' : remembered === 'flight' ? 'flight_budget' : 'hotel_budget';
  const field = choices.length === 0 ? name : `${name} (${choices.join(' or ')})`;
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        ...{ title: 'Flight search', when: 'Whenever I ask for a flight' },
        sources: [{ label: 'Wayline', name: null, site: null }],
        inputs: [
          { name, type, required: true, choices, assume: null },
          { name: 'hotel budget', type: 'money', required: true, choices: [], assume: null },
        ],
      }),
    reads(request) {
      const names = /<names>\n([^]*?)\n<\/names>/.exec(request)?.[1];
      if (names !== undefined) {
        requests.push(request);
        if (typeof fallback === 'object') return fallback;
        const value = (key: string) => (key === name ? choices[0] : undefined) ?? fallback ?? null;
        return Object.fromEntries(names.split('\n').map((key) => [key, value(key)]));
      }
      const over = settledIn(request, NOT_SAID);
      if (over instanceof Error) throw over;
      if (over !== null) return over;
      const said = /<owner_said>\n([^]*)\n<\/owner_said>/.exec(request)?.[1];
      if (said === undefined) return undefined;
      const items = [older, newer]
        .filter((value) => said.includes(value))
        .map((value) => item({ predicate, value, updates: value === newer ? row(older) : null }));
      return { items: namedIn(request, items) };
    },
    chat: decidesBy(
      (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
      (seen) =>
        seen.blocks.at(-1)?.text?.includes('Flight search, please') === true
          ? calls('ask_owner', { op: 'ask', prompt: 'What else?' })
          : says('All right.'),
    ),
  });
  for (const said of [
    `Whenever I ask for a flight, look at Wayline, with a ${field} and hotel budget.`,
    ...(remembered === true ? ['My hotel budget is 120 euros.', 'My hotel budget is 150 euros.'] : []),
    ...(counts ? ['My passengers are four.', 'My passengers are five.'] : []),
    ...(typeof remembered === 'string' && !counts ? [`My ${remembered} budget is 120 euros.`] : []),
  ]) {
    assert.equal(await d.ask(await d.thread(), said), 'succeeded', tail(d));
    await until('the reading', () => d.rows('SELECT 1 FROM memory_due WHERE read = 0').length === 0);
  }
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Flight search, please.'), 'needs_owner', tail(d));
  const card = d.question(thread);
  assert.ok(card !== null);
  if (type === 'choice') assert.ok(card.prompt.includes(choices.join(' or ')));
  if (remembered === true) assert.match(card.prompt, /hotel budget \(is it 150 euros\?\)/);
  if (counts) assert.match(card.prompt, /passengers \(is it five\?\)/);
  else if (typeof remembered === 'string') assert.ok(!card.prompt.includes(`${remembered} budget`));
  const [run] = d.rows('SELECT run_id FROM cards WHERE id = ?', card.id);
  await d.phone.answer(card.id, { text });
  assert.equal(await d.settled(String(run?.['run_id']), 'needs_owner'), 'succeeded', tail(d));
  const [plan] = d.rows('SELECT plan FROM task_runs ORDER BY rowid DESC LIMIT 1');
  const result = () => {
    const [step] = d.rows(
      "SELECT result_blob FROM steps WHERE tool = 'ask_owner' AND run_id = ? ORDER BY n DESC LIMIT 1",
      String(run?.['run_id']),
    );
    const raw = d.host.port('blobs').readNow(String(step?.['result_blob']));
    assert.ok(raw);
    const { result } = JSON.parse(new TextDecoder().decode(raw)) as {
      result: { content: { text: string }[]; labels: JsonObject };
    };
    const { task } = JSON.parse(result.content[0]?.text ?? '') as { task: JsonObject };
    return { task, labels: result.labels };
  };
  const saved = JSON.parse(String(plan?.['plan'])) as { inputs: JsonObject[]; missing: string[] };
  return { ...saved, result, requests };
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
  '180 EUR. Passengers: 3, oder vielleicht nur 2',
  'Passengers: three, or possibly only two. Hotel budget:180 EUR.',
]) {
  test(`tasks.scope: an independent price survives the alternatives in "${words}"`, async (t) => {
    const plan = await answer(t, 'passengers', 'number', words, '2', false);
    checkReply(plan, { 'hotel budget': '180 EUR' }, ['passengers']);
    assert.deepEqual(plan.requests, []);
  });
}

test('tasks.scope: a separate flight answer survives a wrapped hotel correction', async (t) => {
  const words = '900 EUR, Hotel budget —\nKorrektur, 180 EUR statt 150 EUR.';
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
