import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Stems } from '../../src/memory/retrieve/stems.ts';
import { gradesOf } from '../../src/bots/delegation/comparison.ts';
import { asksToSendOn } from '../../src/bots/delegation/sent-on.ts';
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
import * as PAIRS from './telling-pairs.ts';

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

/** Nobody watches that run: it is as one that an automation has begun. */
const alone = (x: DelegationTest, id: string): void => {
  x.tx((tx) => tx.prepare("UPDATE runs SET attended = 0, source = 'bot' WHERE id = ?").run([id]));
};

test('sensitive.unattended: a question, a part and a word go without what tells it, and the bot reads what was left out', async (t) => {
  const x = await delegationLab(t);
  told(x, 'peanuts');
  x.plays(
    'primary',
    consult('research', `What is a good dinner? ${PEANUTS}`, {
      disclose: [PEANUTS, 'There are four guests.'],
    }),
    spawn('Dinner', ['memory'], { bot: 'research', instructions: `Find a dinner. ${PEANUTS} Four guests.` }),
    () => {
      const childRunId = x.runs("link = 'spawn'").at(-1)?.id ?? '';
      return calls({
        name: 'spawn_task',
        args: { op: 'message', childRunId, text: `It is on Friday. ${PEANUTS}` },
      });
    },
    says('It is asked for.'),
  );
  x.plays('research/consult', says('Rice.'));
  x.plays(
    'research/child',
    slowly(60_000, calls({ name: 'memory', args: { op: 'search', query: 'x' } })),
    says('Rice.'),
  );
  const id = x.say(x.chat(), 'What about dinner?');
  alone(x, id);
  await x.quiet();
  assert.equal(x.asks().length, 0);
  const got = await x.results(id);
  assert.deepEqual(
    got.map((g) => [g.error, g.facts['leftOut'], g.facts['why']]),
    [[PEANUTS, PEANUTS], [PEANUTS], [PEANUTS]].map((leftOut) => [
      ...[false, leftOut, 'Research has not been told this, and nobody was there to be asked.'],
    ]),
  );
  const read = [...x.requests('research/consult'), ...x.requests('research/child')].join('\n');
  for (const said of [
    'What is a good dinner?',
    'There are four guests.',
    'Find a dinner.',
    'It is on Friday.',
  ])
    assert.ok(read.includes(said), said);
  assert.doesNotMatch(read, /peanut/i);
});

test('sensitive.unattended: a task waits for the owner, and so does what is nothing without it', async (t) => {
  const x = await delegationLab(t);
  told(x, 'peanuts');
  for (const turn of [
    handoff('research', { title: 'Dinner', body: `Find a dinner. ${PEANUTS}` }),
    consult('research', 'What can one eat who is allergic to peanuts?'),
    spawn('Dinner without peanuts', ['memory'], { bot: 'research' }),
  ]) {
    x.forget();
    const before = x.runs('link IS NOT NULL').length;
    x.plays('primary', turn, says('So.'), says('So it is.'));
    for (const who of ['research/consult', 'research/child', 'research/task']) x.plays(who, says('Rice.'));
    const id = x.say(x.chat(), 'What about dinner?');
    alone(x, id);
    await x.wait(5_000);
    assert.equal(x.run(id).state, 'needs_owner');
    assert.equal(x.runs('link IS NOT NULL').length, before);
    x.decide(x.asks()[0]?.id ?? '', 'once');
    await x.quiet();
    assert.equal(x.runs('link IS NOT NULL').length > before, true);
    assert.equal(x.run(id).state, 'succeeded');
  }
});

test('sensitive.shown: a name counts only in the thread in which the fact was shown', async (t) => {
  const x = await delegationLab(t);
  told(x, 'Kim', ['primary'], 'doctor/therapist');
  const [fact] = x.rows();
  const ask = async (thread: string, who = 'Kim'): Promise<number> => {
    x.plays('primary', consult('research', `Which numbers did ${who} from sales send?`), says('So.'));
    x.plays('research/consult', says('Seven.'));
    await x.talk(thread, 'Get the sales numbers.');
    const n = x.asks().length;
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
    x.forget();
    return n;
  };
  const [other, found, given, heard] = [x.chat(), x.chat(), x.chat(), x.chat()];
  assert.equal(await ask(other), 0, 'not shown');

  // A tool has found it.
  x.plays('primary', calls({ name: 'memory', args: { op: 'search', query: 'therapist' } }), says('Kim.'));
  await x.talk(found, 'Who is my therapist?');
  assert.equal(await ask(found), 1, 'found by the memory tool');

  // It came with a prompt.
  x.plays('primary', says('Hello.'));
  const id = await x.talk(given, 'Hello.');
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO recall_log (id, run_id, query, gated, items, tokens, origin, labels, created_at)
         VALUES ('rcl_1', ?, '', 0, ?, 1, 'system', '{}', 0)`,
      )
      .run([id, JSON.stringify([{ ref: fact?.id, kind: 'fact', score: 1 }])]),
  );
  assert.equal(await ask(given), 1, 'came with a prompt');

  // The owner has told it there.
  x.plays('primary', says('Noted.'));
  const said = await x.talk(heard, 'Hello again.');
  x.tx((tx) =>
    tx
      .prepare(
        `INSERT INTO facts (id, kind, scope, space, subject, predicate, value, origin, labels, sensitivity, valid_from,
           known_to, known_by, unsure, confidence, search_terms, created_at, source_msg)
         SELECT 'fct_0000000000000000000000NOOR', kind, scope, space, subject, 'doctor/dentist', 'Noor',
           origin, labels, sensitivity, valid_from, known_to, known_by, unsure, confidence, '', created_at,
           (SELECT id FROM messages WHERE run_id = ? LIMIT 1) FROM facts WHERE id = ?`,
      )
      .run([said, fact?.id ?? '']),
  );
  assert.equal(await ask(heard, 'Noor'), 1, 'told there');
  assert.equal(await ask(other, 'Noor'), 0, 'and not elsewhere');
  assert.equal(await ask(other), 0, 'and still not in the first one');
});

test('sensitive.forwarded: a message of the owner is passed on unasked only when they asked for just that', async (t) => {
  const x = await delegationLab(t, { bots: { research: ['work'], home: ['personal'] } });
  told(x, 'epilepsy', ['primary'], 'condition/epilepsy');
  const SECRET = 'Only between us: my epilepsy is back. What should I pack for the train?';
  const pass = async ({
    said,
    bot = 'research',
    message,
  }: {
    said: string[];
    bot?: string;
    message?: (thread: string) => string;
  }): Promise<{ asks: number; tasks: number }> => {
    x.forget();
    const [thread, before] = [x.chat(), x.tasks().length];
    for (const text of said.slice(0, -1)) {
      x.plays('primary', says('Yes.'));
      await x.talk(thread, text);
    }
    x.plays(
      'primary',
      () =>
        handoff(bot, {
          forwardMessageId: message?.(thread) ?? 'last',
          ...(bot === 'home' ? { space: 'personal' } : {}),
        }),
      says('Passed on.'),
    );
    x.plays(`${bot}/task`, says('Done.'));
    await x.talk(thread, said.at(-1) ?? '');
    const asks = x.asks().length;
    if (asks > 0) assert.match(JSON.stringify(x.cards('approval').at(-1)?.body), /epilepsy/);
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
    return { asks, tasks: x.tasks().length - before };
  };
  const first = (thread: string): string =>
    String(
      x.store.readTx((r) =>
        r.prepare("SELECT id FROM messages WHERE thread_id = ? AND role = 'owner' ORDER BY n").get([thread]),
      )?.['id'],
    );
  assert.deepEqual(await pass({ said: [SECRET] }), { asks: 1, tasks: 1 }, 'to a bot beside it');
  assert.deepEqual(await pass({ said: [SECRET], bot: 'home' }), { asks: 1, tasks: 1 }, 'to the other space');
  assert.deepEqual(
    await pass({ said: [SECRET, 'When does the train to Basel leave?'], message: first }),
    { asks: 1, tasks: 1 },
    'an earlier one',
  );
  for (const said of [
    ['Tell Research this: my epilepsy is back.'],
    ['My epilepsy is back.', 'Tell Research this'],
  ])
    assert.deepEqual(await pass({ said, message: first }), { asks: 0, tasks: 1 }, said.join(' / '));
  assert.deepEqual(
    await pass({ said: ['My epilepsy is back.', 'Tell Home this.'], message: first }),
    { asks: 1, tasks: 1 },
    'another bot was named',
  );
  assert.deepEqual(
    await pass({ said: ['My epilepsy is back.', 'Good.', 'Tell Research this.'], message: first }),
    { asks: 1, tasks: 1 },
    'it is not the one right before',
  );
});

test('sensitive.wish: which words of the owner ask for a message to be passed on', () => {
  const names = ['post', 'Post Office'];
  for (const text of [
    'Tell Post this',
    'tell post this: I am ill.',
    'Please send it to Post.',
    'Forward this message to the Post bot, please.',
    'Pass that on to post office',
    'I am ill. Let Post know.',
    'Tell Post: I am ill.',
    'Can you give Post this?',
  ])
    assert.ok(asksToSendOn(text, names), text);
  for (const text of [
    "Don't tell Post this.",
    'Never send this to Post.',
    'Tell Post to find a doctor. I am ill.',
    'Tell Post that this is fine.',
    'Did you tell Post this?',
    'Tell Research this.',
    'Send this to Poster.',
    'Ask Post for the letters. This is between us.',
    'What does the post say about this?',
  ])
    assert.ok(!asksToSendOn(text, names), text);
});

test('sensitive.words: rare words of health and long numbers always count, the rest only when it was shown', () => {
  const stems = new Stems();
  const grade = { always: 'strong', shown: 'weak', never: null } as const;
  try {
    for (const [name, list] of Object.entries(PAIRS))
      for (const { predicate, value, text, hits } of list)
        assert.deepEqual(
          gradesOf(stems, text, [{ predicate, value }]),
          [grade[hits]],
          `${name}: ${value} | ${text}`,
        );
  } finally {
    stems.close();
  }
  const asks = (list: readonly PAIRS.Pair[], when: PAIRS.Pair['hits'][]): number =>
    list.filter((p) => when.includes(p.hits)).length;
  // How many harmless ones ask: where the fact was not shown, and where it was.
  const harmless = [PAIRS.AUDIT_HARMLESS, PAIRS.OWN_HARMLESS, PAIRS.FRESH_HARMLESS];
  assert.deepEqual(
    harmless.map((l) => [l.length, asks(l, ['always']), asks(l, ['always', 'shown'])]),
    [
      [11, 0, 4],
      [20, 1, 9],
      [20, 2, 9],
    ],
  );
  const telling = [PAIRS.AUDIT_TELLING, PAIRS.OWN_TELLING, PAIRS.FRESH_TELLING];
  assert.deepEqual(
    telling.map((l) => [l.length, asks(l, ['always']), asks(l, ['always', 'shown'])]),
    [
      [11, 7, 11],
      [20, 17, 20],
      [20, 20, 20],
    ],
  );
});
