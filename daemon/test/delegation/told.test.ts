import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { ReadOwner } from '../../src/policy/owner-reader.ts';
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
import { DEVICE } from '../support/temp-store.ts';

/** The words of what is kept, which here only name a time in history. */
const DOUBTFUL = 'It is on the Great Depression.';
const ASKED = `Find three books. ${DOUBTFUL}`;

async function lab(
  t: TestContext,
  bots?: Record<string, string[]>,
  readOwner?: ReadOwner,
): Promise<DelegationTest> {
  const x = await delegationLab(t, {
    ...(bots === undefined ? {} : { bots }),
    ...(readOwner === undefined ? {} : { readOwner }),
  });
  x.tx((tx) => {
    putFact(tx, {
      ...{ id: 'fct_0000000000000000000000DEPR', scope: 'space:work', space: 'work', subject: 'owner' },
      ...{ predicate: 'condition/depression', value: 'depression, in treatment' },
      ...{ since: x.clock.now(), told: ['primary'] },
    });
  });
  return x;
}
interface Note {
  id: string;
  threadId: string;
  runId: string;
  state: string;
  text: string;
  actions: string[];
}
const notes = (x: DelegationTest): Note[] =>
  x.store.readTx((r) =>
    r
      .prepare(
        `SELECT id, thread_id, run_id, state, body FROM cards
         WHERE kind = 'notice' AND json_extract(body, '$.code') = 'told_bot' ORDER BY id`,
      )
      .all()
      .map((c) => ({
        ...{
          id: String(c['id']),
          threadId: String(c['thread_id']),
          runId: String(c['run_id']),
          state: String(c['state']),
        },
        ...(JSON.parse(String(c['body'])) as Pick<Note, 'text' | 'actions'>),
      })),
  );
/** What stands in the thread of a run and in its task. */
const heldOf = (x: DelegationTest, runId: string): string =>
  x.store.readTx((r) =>
    JSON.stringify([
      r
        .prepare('SELECT title FROM threads WHERE id = (SELECT thread_id FROM runs WHERE id = ?)')
        .all([runId]),
      r
        .prepare('SELECT blocks FROM messages WHERE thread_id = (SELECT thread_id FROM runs WHERE id = ?)')
        .all([runId]),
      r
        .prepare('SELECT title, body FROM tasks WHERE thread_id = (SELECT thread_id FROM runs WHERE id = ?)')
        .all([runId]),
    ]),
  );
const long = () => slowly(60_000, calls({ name: 'memory', args: { op: 'search', query: 'x' } }));
const alone = (x: DelegationTest, id: string): void => {
  x.tx((tx) => tx.prepare("UPDATE runs SET attended = 0, source = 'bot' WHERE id = ?").run([id]));
};

test('told.undo: a doubtful question, part and task go at once, the thread says so, and Undo takes them back', async (t) => {
  const x = await lab(t);
  const cases = {
    consult: consult('research', ASKED),
    child: spawn('Books', ['memory'], { bot: 'research', instructions: ASKED }),
    task: handoff('research', { title: 'Books', body: ASKED }),
  };
  for (const [name, turn] of Object.entries(cases)) {
    x.forget();
    const thread = x.chat();
    x.plays('primary', turn, says('So.'), says('So it is.'), says('Well.'));
    x.plays(`research/${name}`, long(), says('Three books.'));
    const id = x.say(thread, 'Find me books.');
    await x.wait(1_000);
    assert.equal(x.asks().length, 0, `${name}: nothing is asked`);
    const told = x.runs('link IS NOT NULL').at(-1);
    const note = notes(x).at(-1);
    assert.deepEqual([note?.threadId, note?.runId, note?.actions], [thread, told?.id, ['undo', 'ack']], name);
    assert.match(note?.text ?? '', /Research/);
    assert.ok(note?.text.includes(DOUBTFUL), `${name}: it quotes the sentence`);
    assert.ok(!note?.text.includes('three books'), `${name}: and no other one`);
    assert.match(heldOf(x, told?.id ?? ''), /Depression/);

    x.press('told_bot', 'undo');
    await x.quiet();
    assert.equal(x.run(told?.id ?? '').state, 'cancelled', name);
    assert.doesNotMatch(heldOf(x, told?.id ?? ''), /Depression/, `${name}: it is out`);
    assert.equal(x.run(id).state, 'succeeded', `${name}: the talk goes on`);
    assert.equal(x.tasks("state IN ('open', 'claimed')").length, 0);
  }
});

test('told.undo: from then on that bot is asked about from this thread, and others are not', async (t) => {
  const x = await lab(t, { research: ['work'], post: ['work'] });
  const thread = x.chat();
  const ask = async (bot: string): Promise<number> => {
    x.forget();
    x.plays('primary', consult(bot, ASKED), says('So.'));
    x.plays(`${bot}/consult`, says('Three books.'));
    await x.talk(thread, 'Find me books.');
    const n = x.asks().length;
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
    return n;
  };
  assert.equal(await ask('research'), 0);
  assert.equal(await ask('research'), 0, 'an OK or no answer changes nothing');
  x.press('told_bot', 'undo');
  await x.quiet();
  assert.equal(await ask('research'), 1);
  assert.equal(await ask('post'), 0);
});

/** What an order or an earlier yes lets through, although nobody was asked. */
const FACTS = [
  ['epilepsy', 'condition/epilepsy'],
  ['peanuts', 'allergic_to/peanuts'],
] as const;
async function withFacts(t: TestContext, readOwner?: ReadOwner): Promise<DelegationTest> {
  const x = await lab(t, { research: ['work'], post: ['work'] }, readOwner);
  x.tx((tx) => {
    for (const [value, predicate] of FACTS)
      putFact(tx, {
        ...{ id: `fct_${value.toUpperCase().padStart(26, '0')}`, scope: 'space:work', space: 'work' },
        ...{ subject: 'owner', predicate, value, since: x.clock.now(), told: ['primary'] },
      });
  });
  return x;
}
const ORDER = 'Have Research find a hotel for somebody with epilepsy and without peanuts.';
const HOTEL = 'Find a hotel by the sea. One guest has epilepsy. The kitchen must do without peanuts.';

test('told.passed: what an order of the owner lets through stands on one notice for each hand-off, the first time', async (t) => {
  const x = await withFacts(t, (q) => {
    const newest = q.said.at(-1);
    return Promise.resolve(newest?.text === ORDER ? { message: newest.id, receivers: [] } : 'not');
  });
  const thread = x.chat();
  const give = async (chat: string, bot = 'research', said = 'Go on.'): Promise<Note[]> => {
    const before = notes(x).length;
    x.forget();
    x.plays('primary', handoff(bot, { title: 'A hotel', body: HOTEL }), says('So.'), says('There it is.'));
    x.plays(`${bot}/task`, says('The Blue Hotel.'));
    await x.talk(chat, said);
    await x.quiet();
    return notes(x).slice(before);
  };
  const [note, ...more] = await give(thread, 'research', ORDER);
  assert.equal(more.length, 0, 'one for both facts');
  assert.equal(x.asks().length, 0);
  assert.deepEqual([note?.threadId, note?.actions], [thread, ['undo', 'ack']]);
  assert.match(note?.text ?? '', /Told Research something private, as you have ordered or allowed/);
  for (const said of ['One guest has epilepsy.', 'The kitchen must do without peanuts.'])
    assert.ok(note?.text.includes(said), said);
  assert.ok(!note?.text.includes('by the sea'));
  assert.equal((await give(thread)).length, 0, 'and not again in that chat');

  x.press('told_bot', 'undo');
  await x.quiet();
  assert.doesNotMatch(heldOf(x, note?.runId ?? ''), /epilepsy/);
  x.forget();
  x.plays('primary', handoff('research', { title: 'A hotel', body: HOTEL }), says('So.'));
  await x.talk(thread, 'Go on.');
  assert.equal(x.asks().length, 1, 'the order lets it through no more');
});

test('told.passed: an earlier yes shows it once in each chat, and not in the one where the card stood', async (t) => {
  const x = await withFacts(t);
  const ask = async (chat: string): Promise<[number, number]> => {
    const before = notes(x).length;
    x.forget();
    x.plays('primary', consult('research', 'Which hotels suit somebody with epilepsy?'), says('So.'));
    x.plays('research/consult', says('The Blue Hotel.'));
    await x.talk(chat, 'Go on.');
    const asked = x.asks().length;
    for (const a of x.asks()) x.decide(a.id, 'once');
    await x.quiet();
    return [asked, notes(x).length - before];
  };
  const [first, second] = [x.chat(), x.chat()];
  assert.deepEqual(await ask(first), [1, 0]);
  assert.deepEqual(await ask(first), [0, 0], 'they have read it on the card');
  assert.deepEqual(await ask(second), [0, 1]);
  assert.deepEqual(await ask(second), [0, 0]);
  x.press('told_bot', 'undo');
  await x.quiet();
  // The yes is over everywhere, and a new one holds again.
  assert.deepEqual(await ask(first), [1, 0]);
  assert.deepEqual(await ask(second), [0, 1], 'shown anew, as it was taken back since');
});

test('told.message: what a running child is told stands on the same notice, and Undo ends it with what it began', async (t) => {
  const x = await lab(t);
  x.plays(
    'primary',
    spawn('Books', ['memory'], { bot: 'research', instructions: ASKED }),
    () =>
      calls({
        name: 'spawn_task',
        args: {
          op: 'message',
          childRunId: x.runs("link = 'spawn'").at(-1)?.id ?? '',
          text: 'No novels. The Great Depression in films is fine too.',
        },
      }),
    says('So.'),
  );
  x.plays('research/child', long(), says('Three.'));
  x.say(x.chat(), 'Find me books.');
  await x.wait(5_000);
  const [note, ...more] = notes(x);
  assert.equal(more.length, 0);
  assert.ok(note?.text.includes(DOUBTFUL));
  assert.ok(note?.text.includes('The Great Depression in films is fine too.'));
  assert.ok(!note?.text.includes('No novels'));
  x.press('told_bot', 'undo');
  await x.quiet();
  assert.doesNotMatch(heldOf(x, note?.runId ?? ''), /Depression/);
});

test('told.crash: what was taken back is out after the next start, and once', async (t) => {
  const x = await lab(t);
  x.plays('primary', consult('research', ASKED), says('So.'));
  x.plays('research/consult', says('Three books.'));
  await x.talk(x.chat(), 'Find me books.');
  await x.quiet();
  const [note] = notes(x);
  const run = note?.runId ?? '';
  // The tap is written down, and nothing behind it has happened.
  x.tx((tx) => {
    tx.updateCard(note?.id ?? '', {
      ...{ state: 'resolved', resolvedBy: DEVICE },
      body: { code: 'told_bot', text: note?.text ?? '', actions: [] },
    });
  });
  assert.match(heldOf(x, run), /Depression/);
  await x.crash();
  await x.quiet();
  assert.doesNotMatch(heldOf(x, run), /Depression/);
  const purges = (): number =>
    Number(
      x.store.readTx((r) => r.prepare("SELECT count(*) AS n FROM tombstones WHERE mode = 'purge'").get())?.[
        'n'
      ],
    );
  assert.equal(purges(), 1);
  await x.crash();
  await x.quiet();
  assert.equal(purges(), 1);
});

test('told.done: a task that is done is taken back too, and what the owner has written there since stays', async (t) => {
  const x = await lab(t);
  x.plays(
    'primary',
    handoff('research', { title: 'Books', body: ASKED }),
    says('So.'),
    says('There they are.'),
  );
  x.plays('research/task', says('Three books.'));
  await x.talk(x.chat(), 'Find me books.');
  await x.quiet();
  const [task] = x.tasks();
  assert.equal(task?.state, 'done');
  x.plays('research', says('With pleasure.'));
  x.plays('research/task', says('With pleasure.'));
  await x.talk(task.threadId ?? '', 'Thank you for the list.');
  x.press('told_bot', 'undo');
  await x.quiet();
  const held = heldOf(x, notes(x)[0]?.runId ?? '');
  assert.doesNotMatch(held, /Depression/);
  assert.match(held, /Thank you for the list/);
  assert.equal(x.tasks()[0]?.state, 'done');
});

test('told.asks: another space is asked about, and what runs alone leaves the sentence out', async (t) => {
  const x = await lab(t, { research: ['work'], home: ['personal'] });
  x.plays('primary', handoff('home', { title: 'Books', body: ASKED, space: 'personal' }), says('So.'));
  await x.talk(x.chat(), 'Give it to Home.');
  assert.equal(x.asks().length, 1);
  assert.match(JSON.stringify(x.asks()[0]?.decision.rules), /floor\.sensitive/);
  for (const a of x.asks()) x.decide(a.id, 'once');
  x.plays('home/task', says('Three books.'));
  await x.quiet();

  x.forget();
  x.plays('primary', consult('research', ASKED), says('So.'));
  x.plays('research/consult', says('Three books.'));
  const id = x.say(x.chat(), 'Find me books.');
  alone(x, id);
  await x.quiet();
  assert.equal(x.asks().length, 0);
  assert.deepEqual((await x.results(id))[0]?.facts['leftOut'], [DOUBTFUL]);
  assert.equal(notes(x).length, 0);
});
