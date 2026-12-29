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
      if (request.includes('<budgets>')) {
        requests.push(request);
        const best = requests.length === 1 ? fallback : '180 EUR';
        const gives = text.includes('instead') && typeof best === 'string';
        const budgets = JSON.parse(/<budgets>\n(.*)\n/.exec(request)?.[1] ?? '[]') as string[];
        return Object.fromEntries(
          budgets.map((name) => [name, { is: gives ? 'gives' : 'other', value: gives ? best : null }]),
        );
      }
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

for (const yes of ['Yes', '> Yes'])
  test(`tasks.maybe: ask once about a past price and check who says "${yes}"`, async (t) => {
    const prompts: string[] = [];
    let asks = 0;
    const d = await teachDay(t, {
      writes: () =>
        proposal({
          ...{ title: 'Flight search', when: 'Whenever I ask for a flight' },
          sources: [{ label: 'Wayline', name: null, site: null }],
          inputs: [{ name: 'flight budget', type: 'money', required: true, choices: [], assume: null }],
        }),
      reads: (request) =>
        request.includes('<budgets>')
          ? {
              'flight budget': request.includes('last time')
                ? { is: 'other', value: '400 EUR' }
                : { is: 'accepts', value: null },
            }
          : request.includes('<owner_said>')
            ? { items: [] }
            : undefined,
      chat: decidesBy(
        (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
        (seen) => {
          const all = seen.blocks.map((b) => b.text ?? '').join('\n');
          if (!all.includes('Flight search, please') || asks++ >= 2) return says('All right.');
          return calls('ask_owner', { op: 'ask', prompt: 'What else?' });
        },
      ),
    });
    const words = 'Whenever I ask for a flight, look at Wayline, with a flight budget.';
    assert.equal(await d.ask(await d.thread(), words), 'succeeded', tail(d));
    const thread = await d.thread();
    assert.equal(await d.ask(thread, 'Flight search, please.'), 'needs_owner', tail(d));
    let last: string | undefined;
    let run = '';
    for (const text of ['I paid 400 EUR last time', yes]) {
      await until('a question', () => ![undefined, last].includes(d.question(thread)?.id));
      const card = d.question(thread);
      assert.ok(card);
      last = card.id;
      prompts.push(card.prompt);
      run = String(d.rows('SELECT run_id FROM cards WHERE id = ?', card.id)[0]?.['run_id']);
      await d.phone.answer(card.id, { text });
    }
    assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', tail(d));
    assert.equal(prompts[1], 'Is 400 EUR your flight budget?');
    const [row] = d.rows('SELECT plan FROM task_runs ORDER BY rowid DESC LIMIT 1');
    const { inputs } = JSON.parse(String(row?.['plan'])) as { inputs: JsonObject[] };
    assert.deepEqual(
      inputs,
      yes === 'Yes' ? [{ name: 'flight budget', value: '400 EUR', from: 'answer' }] : [],
    );
  });

const hotel = { name: 'hotel budget', value: '150 euros', from: 'memory', isOpen: true };

interface Kind {
  kind: string;
  ask: [name: string, type: string];
  text: string;
  writer?: string;
  remembered?: boolean;
  inputs: { name: string; value: string; from: string; isOpen?: boolean }[];
  missing: string[];
  requests: number;
}
// One of each kind. Every other sentence is in replies.test.ts, where no daemon has to start for it.
const kinds: Kind[] = [
  {
    ...{ kind: 'a refusal names no choice', ask: ['company', 'choice'], text: 'not for Hertz' },
    ...{ inputs: [hotel], missing: ['company'], requests: 2 },
  },
  {
    ...{ kind: 'one amount answers the missing budget', ask: ['flight budget', 'money'], text: '900 euros' },
    inputs: [{ name: 'flight budget', value: '900 EUR', from: 'answer' }, hotel],
    ...{ missing: [], requests: 0 },
  },
  {
    ...{ kind: 'the writer reads a correction', ask: ['passengers', 'number'], writer: '180 EUR' },
    text: '2 passengers. Hotel budget: 180 EUR instead of 150 EUR.',
    inputs: [
      { name: 'passengers', value: '2', from: 'answer' },
      { name: 'hotel budget', value: '180 EUR', from: 'answer' },
    ],
    ...{ missing: [], requests: 2 },
  },
  {
    ...{
      kind: 'the writer cannot bring the old price back',
      ask: ['passengers', 'number'],
      writer: '150 EUR',
    },
    text: '2 passengers. Hotel budget: 180 EUR instead of 150 EUR.',
    inputs: [{ name: 'passengers', value: '2', from: 'answer' }, hotel],
    ...{ missing: [], requests: 2 },
  },
  {
    ...{ kind: 'two prices stay open', ask: ['passengers', 'number'], writer: '180 EUR' },
    text: 'Hotel budget: 180 EUR for the 2 passengers or up to 220 including taxes. Passengers: 3.',
    inputs: [{ name: 'passengers', value: '3', from: 'answer' }, hotel],
    ...{ missing: [], requests: 2 },
  },
  {
    ...{ kind: 'two prices settle nothing', ask: ['flight budget', 'money'], writer: '220 EUR' },
    ...{ text: 'Hotel budget: 180 EUR or 220 EUR.', remembered: false },
    ...{ inputs: [], missing: ['flight budget', 'hotel budget'], requests: 2 },
  },
  {
    ...{ kind: 'a question answers nothing', ask: ['passengers', 'number'], writer: '150 euros' },
    text: '2 passengers, 150 euros, is that for 2 nights or 3?',
    inputs: [{ name: 'passengers', value: '2', from: 'answer' }, hotel],
    ...{ missing: [], requests: 2 },
  },
];
for (const { kind, ask, text, writer, remembered, inputs, missing, requests } of kinds)
  test(`tasks.reply: ${kind}`, async (t) => {
    const plan = await answer(t, ask[0], ask[1], text, writer, remembered);
    assert.deepEqual(plan.inputs, inputs);
    assert.deepEqual(plan.missing, missing);
    assert.equal(plan.requests.length, requests);
    const { task, labels } = plan.result();
    assert.deepEqual(task['leftOpen'], missing);
    assert.deepEqual(task['inputs'], Object.fromEntries(inputs.map((i) => [i.name, i.value])));
    const isPrivate = inputs.some((i) => i.from === 'memory');
    assert.equal(labels['private'], isPrivate);
    assert.deepEqual(labels['privateSources'], isPrivate ? ['memory:personal'] : []);
  });

test('audit.daemon: one price in the initial request names only the hotel', async (t) => {
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        title: 'Trip search',
        when: 'Whenever I ask for a trip',
        sources: [{ label: 'Wayline', name: null, site: null }],
        inputs: ['hotel budget', 'flight budget'].map((name) => ({
          name,
          type: 'money',
          required: true,
          choices: [],
          assume: null,
        })),
      }),
    reads: (request) => (request.includes('<owner_said>') ? { items: [] } : undefined),
    chat: decidesBy(
      (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
      (seen) =>
        seen.blocks.some((b) => b.text?.includes('Trip search, please'))
          ? calls('ask_owner', { op: 'ask', prompt: 'What else?' })
          : says('All right.'),
    ),
  });
  assert.equal(
    await d.ask(
      await d.thread(),
      'Whenever I ask for a trip, look at Wayline with a hotel budget and a flight budget.',
    ),
    'succeeded',
    tail(d),
  );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Trip search, please. Hotel budget 120 EUR.'), 'needs_owner', tail(d));
  const card = d.question(thread) ?? assert.fail();
  assert.match(card.prompt, /flight budget/);
  assert.doesNotMatch(card.prompt, /hotel budget/);
});

test('round2.15: the owner can supply a previously declined budget alongside the remaining one', async (t) => {
  let asks = 0;
  const names = ['hotel budget', 'flight budget'];
  const d = await teachDay(t, {
    writes: () =>
      proposal({
        title: 'Trip search',
        when: 'Whenever I ask for a trip',
        sources: [{ label: 'Wayline', name: null, site: null }],
        inputs: names.map((name) => ({ name, type: 'money', required: true, choices: [], assume: null })),
      }),
    reads: (request) =>
      request.includes('<budgets>')
        ? { 'hotel budget': { is: 'refuses', value: null }, 'flight budget': { is: 'other', value: null } }
        : request.includes('<owner_said>')
          ? { items: [] }
          : undefined,
    chat: decidesBy(
      (words) => (words.startsWith('Whenever') ? { as: 'task' } : null),
      (seen) =>
        seen.blocks.some((b) => b.text?.includes('Trip search, please')) && asks++ < 2
          ? calls('ask_owner', { op: 'ask', prompt: 'What else?' })
          : says('All right.'),
    ),
  });
  assert.equal(
    await d.ask(
      await d.thread(),
      'Whenever I ask for a trip, look at Wayline with a hotel budget and a flight budget.',
    ),
    'succeeded',
    tail(d),
  );
  const thread = await d.thread();
  assert.equal(await d.ask(thread, 'Trip search, please.'), 'needs_owner', tail(d));
  const first = d.question(thread) ?? assert.fail();
  const run = String(d.rows('SELECT run_id FROM cards WHERE id = ?', first.id)[0]?.['run_id']);
  await d.phone.answer(first.id, { text: 'Leave the hotel budget open.' });
  await until('the flight question', () => ![undefined, first.id].includes(d.question(thread)?.id));
  const second = d.question(thread) ?? assert.fail();
  assert.doesNotMatch(second.prompt, /hotel budget/);
  await d.phone.answer(second.id, { text: 'Hotel budget 180 EUR. Flight budget 420 EUR.' });
  assert.equal(await d.settled(run, 'needs_owner'), 'succeeded', tail(d));
  const [row] = d.rows('SELECT plan FROM task_runs ORDER BY rowid DESC LIMIT 1');
  const plan = JSON.parse(String(row?.['plan'])) as {
    inputs: JsonObject[];
    missing: string[];
    refused?: string[];
  };
  assert.deepEqual(plan.inputs, [
    { name: 'hotel budget', value: '180 EUR', from: 'answer' },
    { name: 'flight budget', value: '420 EUR', from: 'answer' },
  ]);
  assert.deepEqual(plan.missing, []);
  assert.deepEqual(plan.refused ?? [], []);
});
