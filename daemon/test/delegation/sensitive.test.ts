import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Stems } from '../../src/memory/retrieve/stems.ts';
import { standsIn } from '../../src/bots/delegation/sensitive.ts';
import {
  type DelegationTest,
  consult,
  delegationLab,
  handoff,
  slowly,
  spawn,
} from '../support/delegation-lab.ts';
import { calls, says } from '../support/loop-lab.ts';
import { putFact } from '../support/put-bot.ts';

/** Something that the owner has told these bots alone. */
const told = (
  x: DelegationTest,
  value: string,
  bots = ['primary'],
  predicate = `allergic_to/${value}`,
): void => {
  x.tx((tx) => {
    putFact(tx, {
      ...{
        id: `fct_${value
          .toUpperCase()
          .replace(/[^0-9A-Z]/g, '')
          .padStart(26, '0')}`,
        scope: 'space:work',
        space: 'work',
        subject: 'owner',
      },
      ...{ predicate, value, since: x.clock.now(), told: bots },
    });
  });
};
const PEANUTS = 'They are allergic to peanuts.';

test('sensitive.asks: a question, a part and a task that tell another bot something sensitive wait for the owner', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], home: ['personal'] } });
  told(x, 'peanuts');
  const cases = {
    'a question': consult('research', `What can they eat? ${PEANUTS}`),
    'what is shared': consult('research', 'What can they eat?', { disclose: [PEANUTS] }),
    'a part': spawn('Dinner', ['memory'], { bot: 'research', instructions: `Find a dinner. ${PEANUTS}` }),
    'a title': spawn('Dinner without peanuts', ['memory'], { bot: 'research' }),
    'a task': handoff('research', { title: 'Dinner', body: `Find a dinner. ${PEANUTS}` }),
  };
  for (const [name, turn] of Object.entries(cases)) {
    x.forget();
    const before = x.runs('link IS NOT NULL').length;
    x.plays('primary', turn, says('So.'), says('So it is.'));
    for (const who of ['research/consult', 'research/child', 'research/task']) x.plays(who, says('Rice.'));
    const id = await x.talk(x.chat(), 'What about dinner?');
    assert.equal(x.run(id).state, 'needs_owner', name);
    assert.equal(x.runs('link IS NOT NULL').length, before, `${name}: nothing has begun`);
    const [a] = x.asks();
    assert.deepEqual(
      a?.decision.rules.filter((r) => r.step === 4).map((r) => r.ruleId),
      ['floor.sensitive'],
      name,
    );
    const card = JSON.stringify(x.cards('approval').at(-1)?.body);
    assert.match(card, /This tells research something sensitive that it has not been told\./, name);
    assert.match(card, /peanuts/, `${name}: the owner sees the whole text`);
    x.decide(a?.id ?? '', 'once');
    await x.quiet();
    assert.equal(x.run(id).state, 'succeeded', name);
    assert.ok(x.runs('link IS NOT NULL').length > before, name);
  }
  assert.deepEqual(
    x.rows().map((r) => r.known),
    [['primary']],
    'who knows it is still the owner’s to say',
  );
});

test('sensitive.asks: a word to a child of another bot counts too, and one to its own does not', async (t) => {
  const x = await delegationLab(t);
  told(x, 'peanuts');
  const add = (): ReturnType<typeof calls> => {
    const childRunId = x.runs("link = 'spawn'").at(-1)?.id ?? '';
    return calls({ name: 'spawn_task', args: { op: 'message', childRunId, text: PEANUTS } });
  };
  for (const [bot, asks] of [
    ['research', 1],
    ['primary', 0],
  ] as const) {
    x.forget();
    x.plays('primary', spawn('Dinner', ['memory'], { bot }), add, says('Told.'), says('Rice.'));
    x.plays(
      `${bot}/child`,
      slowly(5_000, calls({ name: 'memory', args: { op: 'search', query: 'x' } })),
      says('Rice.'),
    );
    await x.talk(x.chat(), 'What about dinner?');
    assert.equal(x.asks().length, asks, bot);
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
  }
});

test('sensitive.asks: what the other one knows, what nobody was told alone and what is not said ask for nothing', async (t) => {
  const x = await delegationLab(t);
  told(x, 'peanuts', ['primary', 'research']);
  told(x, 'penicillin', ['research']);
  const texts: string[] = [PEANUTS, 'They cannot have penicillin.', 'What is the best rice?'];
  for (const question of texts) {
    x.plays('primary', consult('research', question), says('So.'));
    x.plays('research/consult', says('Rice.'));
    const id = await x.talk(x.chat(), 'What about dinner?');
    assert.equal(x.run(id).state, 'succeeded', question);
  }
  assert.equal(x.asks().length, 0);
});

test('sensitive.unattended: where nobody is there to answer it is refused, and the bot reads why', async (t) => {
  const x = await delegationLab(t);
  told(x, 'peanuts');
  // The talk of a task ends with a report: its run is attended. One that nobody watches is a run by itself.
  const thread = x.chat();
  const tries: [string, JsonObject][] = [
    ['consult_bot', { op: 'consult', bot: 'research', question: PEANUTS }],
    [
      'spawn_task',
      { op: 'spawn', bot: 'research', title: 'Dinner', instructions: PEANUTS, tools: ['memory'] },
    ],
    ['task', { op: 'handoff', bot: 'research', body: PEANUTS }],
  ];
  x.plays('primary', calls(...tries.map(([name, args]) => ({ name, args }))), says('It cannot be told.'));
  const id = x.say(thread, 'What about dinner?');
  x.tx((tx) => tx.prepare("UPDATE runs SET attended = 0, source = 'bot' WHERE id = ?").run([id]));
  await x.quiet();
  const got = await x.results(id);
  assert.equal(got.length, 3);
  for (const { text } of got)
    assert.match(text, /^policy_blocked: .*something sensitive.*\(reason sensitive\)/);
  assert.equal(x.asks().length, 0);
  assert.equal(x.runs('link IS NOT NULL').length, 0);
});

test('sensitive.words: a value is found in other words around it, and not where it only looks alike', () => {
  const stems = new Stems();
  const is = (predicate: string, value: string, text: string): boolean =>
    standsIn(stems, text, [{ predicate, value }]);
  try {
    for (const [predicate, value, text] of [
      ['allergic_to', 'peanuts', 'Find a dinner without any peanut in it.'],
      ['allergic_to', 'peanuts and walnuts since childhood', 'They have an allergy to walnuts.'],
      ['salary', '85,000 euros a year', 'Is 85000 a fair wage for this?'],
      ['salary', '85,000 euros a year', 'They earn 85k.'],
      ['phone', '+1 202 555 0199', 'Call them at (202) 555-0199.'],
      ['place', '12 Elm Street, Springfield', 'A gym near 12 Elm Street in Springfield'],
      ['medication', 'インスリン', '薬はインスリンです'],
    ] as const)
      assert.ok(is(predicate, value, text), text);
    for (const [predicate, value, text] of [
      ['allergic_to', 'peanuts', 'Which allergies are the most common?'],
      ['salary', '85,000 euros a year', 'How many euros is a dollar?'],
      ['blood_type', 'A', 'What is a good dinner?'],
      ['place', '12 Elm Street, Springfield', 'Is the street closed?'],
      ['savings', '40', 'Give me 40 names.'],
    ] as const)
      assert.ok(!is(predicate, value, text), text);
  } finally {
    stems.close();
  }
});
