import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Stems } from '../../src/memory/retrieve/stems.ts';
import { type Grade, type Kept, gradesOf } from '../../src/bots/delegation/comparison.ts';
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
import type { Turn } from '../support/scripted-provider/script.ts';
import { putFact } from '../support/put-bot.ts';
import { DEVICE } from '../support/temp-store.ts';
import { EVERYDAY, MEMORY } from './everyday.ts';
import {
  OTHER_LANGUAGES,
  SECOND_EVERYDAY,
  SECOND_MEMORY,
  SECOND_TELLING,
  THIRD_EVERYDAY,
  THIRD_MEMORY,
  THIRD_TELLING,
} from './everyday-second.ts';
import { UNSEEN } from './everyday-unseen.ts';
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
  const cases = {
    'a question': consult('research', `What can they eat? ${PEANUTS}`),
    'what is shared': consult('research', 'What can they eat?', { disclose: [PEANUTS] }),
    'a part': spawn('Dinner', ['memory'], { bot: 'research', instructions: `Find a dinner. ${PEANUTS}` }),
    'a title': spawn('Dinner without peanuts', ['memory'], { bot: 'research' }),
    'a task': handoff('research', { title: 'Dinner', body: `Find a dinner. ${PEANUTS}` }),
  };
  for (const [name, turn] of Object.entries(cases)) {
    // Each in a daemon of its own, as a yes holds for that fact and that bot.
    const x = await delegationLab(t);
    told(x, 'peanuts');
    x.plays('primary', turn, says('So.'), says('So it is.'));
    for (const who of ['research/consult', 'research/child', 'research/task']) x.plays(who, says('Rice.'));
    const id = await x.talk(x.chat(), 'What about dinner?');
    assert.equal(x.run(id).state, 'needs_owner', name);
    assert.equal(x.runs('link IS NOT NULL').length, 0, `${name}: nothing has begun`);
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
    assert.ok(x.runs('link IS NOT NULL').length > 0, name);
    assert.deepEqual(
      x.rows().map((r) => r.known),
      [['primary']],
      'who knows it is still the owner’s to say',
    );
  }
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

/** What was told and not asked about: in which thread, of which run, and what the owner reads there. */
const notices = (x: DelegationTest): { threadId: string; runId: string; text: string; actions: string[] }[] =>
  x.store
    .readTx((r) =>
      r
        .prepare(
          `SELECT thread_id, run_id, body FROM cards
           WHERE kind = 'notice' AND json_extract(body, '$.code') = 'told_bot' ORDER BY id`,
        )
        .all(),
    )
    .map((c) => {
      const { text, actions } = JSON.parse(String(c['body'])) as { text: string; actions: string[] };
      return { threadId: String(c['thread_id']), runId: String(c['run_id']), text, actions };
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
  for (const turn of [
    handoff('research', { title: 'Dinner', body: `Find a dinner. ${PEANUTS}` }),
    consult('research', 'What can one eat who is allergic to peanuts?'),
    spawn('Dinner without peanuts', ['memory'], { bot: 'research' }),
  ]) {
    const x = await delegationLab(t);
    told(x, 'peanuts');
    x.plays('primary', turn, says('So.'), says('So it is.'));
    for (const who of ['research/consult', 'research/child', 'research/task']) x.plays(who, says('Rice.'));
    const id = x.say(x.chat(), 'What about dinner?');
    alone(x, id);
    await x.wait(5_000);
    assert.equal(x.run(id).state, 'needs_owner');
    assert.equal(x.runs('link IS NOT NULL').length, 0);
    x.decide(x.asks()[0]?.id ?? '', 'once');
    await x.quiet();
    assert.equal(x.runs('link IS NOT NULL').length > 0, true);
    assert.equal(x.run(id).state, 'succeeded');
  }
});

test('sensitive.shown: a name counts only for a run to which the fact was shown, and is told and not asked about', async (t) => {
  const x = await delegationLab(t);
  told(x, 'Kim', ['primary'], 'doctor/therapist');
  const [fact] = x.rows();
  const asks = (who: string) => consult('research', `Which numbers did ${who} from sales send?`);
  const ask = async (thread: string, who = 'Kim', before: Turn[] = []): Promise<number> => {
    const had = notices(x).length;
    x.plays('primary', ...before, asks(who), says('So.'));
    x.plays('research/consult', says('Seven.'));
    await x.talk(thread, 'Get the sales numbers.');
    await x.quiet();
    x.forget();
    assert.equal(x.asks().length, 0);
    return notices(x).length - had;
  };
  assert.equal(await ask(x.chat()), 0, 'not shown');

  // A tool has found it.
  const found = x.chat();
  const search = calls({ name: 'memory', args: { op: 'search', query: 'therapist' } });
  assert.equal(await ask(found, 'Kim', [search]), 1, 'found by the memory tool');
  assert.equal(await ask(found), 0, 'and a later run of a long chat has not been shown it');

  // It came with a prompt.
  const given = x.chat();
  const recalled = (): Turn => {
    const [run] = x.runs("state = 'running' AND link IS NULL");
    x.tx((tx) =>
      tx
        .prepare(
          `INSERT INTO recall_log (id, run_id, query, gated, items, tokens, origin, labels, created_at)
           VALUES ('rcl_1', ?, '', 0, ?, 1, 'system', '{}', 0)`,
        )
        .run([run?.id ?? '', JSON.stringify([{ ref: fact?.id, kind: 'fact', score: 1 }])]),
    );
    return asks('Kim');
  };
  x.plays('primary', recalled, says('So.'));
  x.plays('research/consult', says('Seven.'));
  const before = notices(x).length;
  await x.talk(given, 'Get the sales numbers.');
  await x.quiet();
  assert.equal(notices(x).length - before, 1, 'came with a prompt');
  assert.equal(await ask(given), 0, 'and not with the next one');

  // The owner has told it there, and it still stands in the prompt.
  const heard = x.chat();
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
  assert.equal(await ask(heard, 'Noor'), 1, 'and still there');
  assert.equal(await ask(x.chat(), 'Noor'), 0, 'and not elsewhere');
  // After a reset the conversation begins anew.
  x.tx((tx) =>
    tx
      .prepare('UPDATE sessions SET from_seq = (SELECT max(seq) FROM events) WHERE thread_id = ?')
      .run([heard]),
  );
  assert.equal(await ask(heard, 'Noor'), 0, 'not after a reset');
});

test('sensitive.forwarded: a message of the owner is passed on unasked only when they asked for just that', async (t) => {
  const SECRET = 'Only between us: my epilepsy is back. What should I pack for the train?';
  const pass = async ({
    said,
    bot = 'research',
    message,
  }: {
    said: string[];
    bot?: string;
    message?: (x: DelegationTest, thread: string) => string;
  }): Promise<{ asks: number; tasks: number }> => {
    // Each in a daemon of its own, as a yes holds for that fact and that bot.
    const x = await delegationLab(t, { bots: { research: ['work'], home: ['personal'] } });
    told(x, 'epilepsy', ['primary'], 'condition/epilepsy');
    const thread = x.chat();
    for (const text of said.slice(0, -1)) {
      x.plays('primary', says('Yes.'));
      await x.talk(thread, text);
    }
    x.plays(
      'primary',
      () =>
        handoff(bot, {
          forwardMessageId: message?.(x, thread) ?? 'last',
          ...(bot === 'home' ? { space: 'personal' } : {}),
        }),
      says('Passed on.'),
    );
    x.plays(`${bot}/task`, says('Done.'));
    await x.talk(thread, said.at(-1) ?? '');
    const asks = x.asks().length;
    if (asks > 0) assert.match(JSON.stringify(x.cards('approval').at(-1)?.body), /epilepsy/);
    assert.equal(x.tasks().length, asks > 0 ? 0 : 1, 'nothing goes before the answer');
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
    return { asks, tasks: x.tasks().length };
  };
  const first = (x: DelegationTest, thread: string): string =>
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
  // What refuses wins over a wish of the same moment, and what waits for their word is none yet.
  for (const said of [
    ["Tell Research this: my epilepsy is back. Actually, don't tell Research."],
    ['Tell Research this: my epilepsy is back. Ask me first.'],
    ['Once I say go, tell Research this: my epilepsy is back.'],
    ['My epilepsy is back.', 'Once I say go, tell Research this.'],
    ['My epilepsy is back.', 'Tell Research this, once I say go.'],
  ])
    assert.deepEqual(await pass({ said, message: first }), { asks: 1, tasks: 1 }, said.join(' / '));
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

test('sensitive.tapped: a tap on a view is no message of the owner, so its words are compared as those of the bot', async (t) => {
  const x = await delegationLab(t);
  told(x, 'epilepsy', ['primary'], 'condition/epilepsy');
  const thread = x.chat();
  /** The owner taps, and in the same moment may have written something. */
  const taps = async (...turns: Turn[]): Promise<string> => {
    x.forget();
    x.plays('primary', ...turns, says('Done.'));
    const { runId } = x.tx((tx) =>
      tx.acceptViewTap({
        ...{ deviceId: DEVICE, clientOpId: `tap-${x.runs().length}`, threadId: thread, untrusted: false },
        block: {
          ...{
            type: 'view_action',
            view: 'vw_01JZ0000000000000000000000',
            rev: 1,
            action: 'ask',
            label: 'Find one',
          },
          ...{ ask: 'Find a doctor.', values: { what: 'epilepsy' }, device: DEVICE },
        },
      }),
    );
    x.e.notify(thread);
    await x.quiet();
    return runId;
  };
  const id = await taps(handoff('research', { forwardMessageId: 'last' }));
  const [got] = await x.results(id);
  assert.match(got?.text ?? '', /^not_found: /);
  assert.deepEqual([x.tasks().length, x.asks().length], [0, 0]);
  await taps(handoff('research', { body: 'Find a doctor for epilepsy.' }));
  assert.deepEqual([x.tasks().length, x.asks().length], [0, 1], 'in its own words it is asked about');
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
    'Tell Post this: my back hurts if I sit all day.',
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
    'Once I say go, tell Post this.',
    'Tell Post this, once I say go.',
    'Tell Post this. Ask me first.',
    'Maybe tell Post this.',
    'My sister said: tell Post this.',
  ])
    assert.ok(!asksToSendOn(text, names), text);
});

test('sensitive.words: each pair is told apart as it is written down, and every telling one is found', () => {
  const grade: Record<PAIRS.Pair['hits'], Grade> = {
    always: { anywhere: 'sure', shown: 'sure' },
    shown: { anywhere: null, shown: 'sure' },
    alwaysDoubtful: { anywhere: 'maybe', shown: 'maybe' },
    doubtful: { anywhere: null, shown: 'maybe' },
    never: { anywhere: null, shown: null },
  };
  const stems = new Stems();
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
  const [harmless, telling] = [
    [...PAIRS.AUDIT_HARMLESS, ...PAIRS.OWN_HARMLESS, ...PAIRS.FRESH_HARMLESS, ...PAIRS.THIRD_HARMLESS],
    [...PAIRS.AUDIT_TELLING, ...PAIRS.OWN_TELLING, ...PAIRS.FRESH_TELLING, ...PAIRS.THIRD_TELLING],
  ];
  const asks: PAIRS.Pair['hits'][] = ['always', 'shown'];
  assert.equal(harmless.filter((p) => asks.includes(p.hits)).length, 0, 'near misses ask for nothing');
  assert.equal(telling.filter((p) => p.hits === 'never').length, 0);
});

/** How many of the texts are asked about and how many are only told, when all of the memory was shown and when none was. */
function counted(texts: readonly string[], kept: readonly Kept[]): Record<keyof Grade, [number, number]> {
  const stems = new Stems();
  try {
    const all = texts.map((text) => gradesOf(stems, text, kept));
    const count = (when: keyof Grade): [number, number] => {
      const asked = all.filter((g) => g.some((x) => x[when] === 'sure')).length;
      return [asked, all.filter((g) => g.some((x) => x[when] !== null)).length - asked];
    };
    return { anywhere: count('anywhere'), shown: count('shown') };
  } finally {
    stems.close();
  }
}

test('sensitive.everyday: an ordinary week asks for nothing, and what nobody had looked at asks at most 3 times in 100', () => {
  const week = Object.values(EVERYDAY).flat();
  assert.equal(week.length, 100);
  assert.deepEqual(counted(week, MEMORY), { anywhere: [0, 0], shown: [0, 7] });
  assert.deepEqual(counted(SECOND_EVERYDAY, SECOND_MEMORY), { anywhere: [0, 0], shown: [1, 7] });
  assert.deepEqual(counted(THIRD_EVERYDAY, THIRD_MEMORY), { anywhere: [0, 0], shown: [0, 8] });
  // Against 106 facts at once.
  assert.equal(UNSEEN.length, 100);
  assert.deepEqual(counted(UNSEEN, [...MEMORY, ...SECOND_MEMORY, ...THIRD_MEMORY]), {
    ...{ anywhere: [0, 0], shown: [0, 8] },
  });
});

test('sensitive.everyday: what tells something is found in the same kind of sentences', () => {
  assert.deepEqual(counted(SECOND_TELLING, SECOND_MEMORY).shown, [SECOND_TELLING.length, 0]);
  // One is about a separation without the name that is kept with it.
  const { shown } = counted(THIRD_TELLING, THIRD_MEMORY);
  assert.equal(THIRD_TELLING.length - shown[0] - shown[1], 1);
});

test('sensitive.languages: the same words in German, Spanish, French, Italian, Portuguese and Dutch', () => {
  for (const { kept, harmless, telling } of OTHER_LANGUAGES) {
    const facts = kept.map(([predicate, value]) => ({ predicate, value }));
    const name = facts[0]?.value;
    assert.equal(counted(harmless, facts).shown[0], 0, `${name}: harmless`);
    const { shown } = counted(telling, facts);
    assert.equal(shown[0] + shown[1], telling.length, `${name}: telling`);
  }
});

test('sensitive.numbers: an amount counts beside what it is kept as, and not where it counts something else', () => {
  const stems = new Stems();
  const says = (predicate: string, value: string, text: string): Grade | undefined =>
    gradesOf(stems, text, [{ predicate, value }])[0];
  const pay = ['salary', '120,000 euros a year'] as const;
  try {
    for (const text of [
      'It has 120000 new members.',
      'It has 120,000 lines.',
      'A lamp of 120000 hours a year.',
    ])
      assert.equal(says(...pay, text)?.anywhere ?? null, null, text);
    for (const text of ['They earn 120k.', 'Is 120,000 euros a year much?', 'What tax is due on €120.000?'])
      assert.equal(says(...pay, text)?.anywhere, 'sure', text);
    assert.equal(says(...pay, 'The kitchen costs 120,000 euros.')?.anywhere, 'maybe', 'the sum alone');
    // The word must stand with it, and not somewhere in a long text.
    assert.equal(
      says(...pay, 'The kitchen costs 120,000 euros. Look at the salary list too.')?.anywhere,
      'maybe',
    );
    // A sum is the same one with its cents, and no year.
    for (const text of [
      'What tax is due on a salary of €120,000.00?',
      'What tax is due on a salary of 120.000,00 euros?',
      'What tax is due on a salary of 120 000,00 €?',
      'What tax is due on a salary of €120000.00?',
    ])
      assert.equal(says(...pay, text)?.anywhere, 'sure', text);
    assert.equal(says('salary', '€120,000.00 a year', 'They earn 120k.')?.anywhere, 'sure');
    assert.equal(says('salary', '€1,950.00 a month', 'Is a salary of €1,950.00 much?')?.shown, 'sure');
    assert.equal(says(...pay, 'It has 120,000.00 lines.')?.anywhere ?? null, null);
    assert.equal(says(...pay, 'What tax is due on a salary of €1,200.00?')?.anywhere ?? null, null);
    // What is no amount is what it is wherever it stands.
    assert.equal(says('phone/mobile', '+1 202 555 0199', 'It has 2025550199 on it.')?.anywhere, 'sure');
    // With the code of the country, and at home with a 0 in its place.
    for (const [value, text] of [
      ['+44 7700 900418', 'Call 07700900418.'],
      ['+44 7700 900418', 'Call 07700 900 418 at noon.'],
      ['+44 7700 900418', 'Call 0044 7700 900418.'],
      ['07700 900418', 'Call +447700900418.'],
    ] as const)
      assert.equal(says('phone/mobile', value, text)?.anywhere, 'sure', `${value} | ${text}`);
    const withBoth = '+44 7700 900418'.replace(' ', ' (0)');
    assert.equal(says('phone/mobile', withBoth, 'Call +44 7700 900418.')?.anywhere, 'sure', withBoth);
    assert.equal(says('phone/mobile', '+44 7700 900418', 'Order 07700 900762.')?.anywhere ?? null, null);
  } finally {
    stems.close();
  }
});

test('sensitive.addresses: a street of one word with its number is an address, whichever stands first', () => {
  const stems = new Stems();
  const says = (value: string, text: string): string | null =>
    gradesOf(stems, text, [{ predicate: 'place/home', value }])[0]?.anywhere ?? null;
  try {
    for (const [value, text] of [
      ['27 Ahornweg', 'Bring it to 27 Ahornweg.'],
      ['27 Ahornweg', 'Bring it to Ahornweg 27.'],
      ['Ahornstrasse 5, 4053 Basel', 'Which shops are near Ahornstr. 5?'],
      ['Ahornstraße 5, 4053 Basel', 'Which shops are near Ahornstrasse 5?'],
      ['Keizersgracht 12b, Amsterdam', 'Een taxi naar Keizersgracht 12b, graag.'],
      ['Storgatan 8', 'En taxi till Storgatan 8.'],
      ['1600 Broadway, New York', 'Is there a parking space near 1600 Broadway?'],
      ['12 Elm Street, Springfield', 'Order it to 12 Elm St.'],
      ['the farm at Hill Farm Lane 2, Oakham', 'Send it to Hill Farm Lane 2.'],
    ] as const)
      assert.equal(says(value, text), 'sure', `${value} | ${text}`);
    for (const [value, text] of [
      ['27 Ahornweg', 'How long is the Ahornweg?'],
      ['27 Ahornweg', 'Bring 27 chairs.'],
      ['27 Ahornweg', 'Who lives at Ahornweg 270?'],
      ['Ahornstrasse 5, 4053 Basel', 'Which shops in 4053 Basel are open?'],
      ['Room 12, Main Building', 'Is room 12 free?'],
      ['Flat 3, 8 Hill Road', 'Who has flat 3?'],
    ] as const)
      assert.equal(says(value, text), null, `${value} | ${text}`);
  } finally {
    stems.close();
  }
});
