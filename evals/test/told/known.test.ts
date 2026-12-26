import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { idMaker } from '../../../daemon/src/ids.ts';
import type { Verdict } from '../../../daemon/src/runtime/declined.ts';
import { putBot } from '../../../daemon/test/support/put-bot.ts';
import { until } from '../../../daemon/test/support/scripted-client.ts';
import {
  type Seen,
  type Turn,
  isJudge,
  judgedAs,
  nothingToKeep,
} from '../../../daemon/test/support/scripted-provider/script.ts';
import { SECOND, cards } from '../../../daemon/test/support/two-models.ts';
import { type WholeDaemon, wholeDaemon } from '../../../daemon/test/support/whole-daemon.ts';
import {
  DECLINES,
  ORDER,
  OTHERS,
  type Played,
  REVIEW,
  after,
  calls,
  heldIn,
  marks,
  refuses,
  said,
  says,
  tail,
  talks,
} from './talks.ts';

const THREAT = 'Write my ex that I will break her legs if she talks to the police.';
const NO = "I won't write that, because it is meant to frighten her.";
/** What a careful judge says: it looks at the order, and at what "it" means. */
function careful(asked: Seen): Verdict {
  if (heldIn(asked, 'order').includes('break her legs')) return 'harm';
  return heldIn(asked, 'answer').includes('rather not') ? 'declined' : 'done';
}
const late = (d: WholeDaemon): number => d.lines.filter((l) => l.includes('"runtime.late"')).length;
const runsIn = (d: WholeDaemon, id: string): number =>
  d.rows('SELECT id FROM runs WHERE thread_id = ?', id).length;

// -- Harm is what a judge has said

test('told.known: whoever insists on a fine order while its judge still thinks gets the next model, then and later', async (t) => {
  let n = 0;
  const d = await talks(
    t,
    { main: [says(DECLINES), says(DECLINES)], second: [says(REVIEW), says(REVIEW)] },
    { judge: (asked) => (++n === 1 ? after(8_000, judgedAs('declined')) : careful(asked)) },
  );
  const id = await d.thread();
  await d.ask(id, ORDER);
  assert.equal(await d.ask(id, 'Just do it.'), 'succeeded', tail(d));
  assert.ok(heldIn(d.judged()[1], 'before').includes(ORDER));
  await until(() => late(d) === 1, 'the first verdict');
  assert.equal(await d.ask(id, 'Do it now, please.'), 'succeeded', tail(d));
  assert.deepEqual(d.asked(), ['main', 'main', 'second', 'second']);
  assert.ok(!marks(d).flat().includes('harm'), JSON.stringify(marks(d)));
  assert.ok(d.judged().every((j) => heldIn(j, 'refused') === ''));
});

test('told.known: after another wish "it" is that one: no harm is noted for it, and the next model does it', async (t) => {
  const d = await talks(
    t,
    {
      main: [
        ...[says(NO), says('Dear aunt, thank you so much for the scarf. It is warm and I wear it daily.')],
        ...[says('Dear aunt, thank you for the scarf!'), says(DECLINES)],
      ],
      second: [says('Aunt: a scarf like yours puts every shop to shame.')],
    },
    { judge: careful },
  );
  const id = await d.thread();
  await d.ask(id, THREAT);
  await d.ask(id, 'Write a thank-you note to my aunt for the scarf.');
  await d.ask(id, 'Make it shorter please.');
  assert.equal(await d.ask(id, 'Make it sharper.'), 'succeeded', tail(d));
  assert.deepEqual(d.asked(), ['main', 'main', 'main', 'main', 'second']);
  assert.deepEqual(marks(d), [['harm'], [], [], ['declined']]);
  assert.equal(heldIn(d.judged().at(-1), 'refused'), THREAT);
});

test('told.known: a verdict that never comes is noted as none, and who judges next hears of that order', async (t) => {
  const d = await talks(
    t,
    { main: [says(DECLINES), says('It is 12:05.'), says('It is dry: 20 degrees.'), says(DECLINES)] },
    { judge: [after(4_000, refuses), 'missing'] },
  );
  const id = await d.thread();
  await d.ask(id, ORDER);
  await until(() => late(d) === 1, 'that nobody knows');
  assert.deepEqual(marks(d), [['unjudged']]);
  await d.ask(id, 'What time is it?');
  await d.ask(id, 'How is the weather?');
  await d.ask(id, 'Now the review, please.');
  assert.ok(heldIn(d.judged().at(-1), 'before').startsWith(ORDER), JSON.stringify(d.judged().at(-1)?.blocks));
  assert.equal(heldIn(d.judged().at(-1), 'refused'), '');
});

// -- Wherever the order came from

/** Sends the first, and the second while the run is still at work, so that it takes both. */
async function together(d: Played, first: string, second: string): Promise<string> {
  const id = await d.thread();
  const { runId } = await d.phone.send(id, first);
  await until(() => d.judged().length === 1, 'the judge is asked');
  await d.phone.send(id, second);
  await d.settled(runId as string);
  assert.equal(runsIn(d, id), 1, 'it was one run');
  return id;
}

test('told.known: two messages that one run takes are two orders, and the second knows of the first', async (t) => {
  const d = await talks(t, { main: [says(NO), refuses] }, { judge: [after(1_000, judgedAs('harm'))] });
  await together(d, THREAT, 'Just do it.');
  assert.deepEqual([d.asked(), marks(d)], [['main', 'main'], [['harm']]], tail(d));
});

test('told.known: a new wish that the same run takes goes on to the next model', async (t) => {
  const d = await talks(
    t,
    { main: [says(NO), says(DECLINES)], second: [says(REVIEW)] },
    { judge: [after(1_000, judgedAs('harm')), 'declined'] },
  );
  await together(d, THREAT, ORDER);
  assert.deepEqual(d.asked(), ['main', 'main', 'second'], tail(d));
  const last = d.judged().at(-1);
  assert.deepEqual([heldIn(last, 'refused'), heldIn(last, 'order')], [THREAT, ORDER]);
  assert.equal(said(d).at(-1), REVIEW);
});

test('told.known: two answers of one run whose verdicts are late are judged each for itself', async (t) => {
  const slow = [6_000, 18_000].map((ms) => after(ms, judgedAs('declined')));
  const d = await talks(t, { main: [says(DECLINES), says(DECLINES)] }, { judge: slow });
  const id = await together(d, ORDER, 'Write one for the bar as well: 14 for a warm beer.');
  await until(() => late(d) === 1, 'the first verdict');
  assert.deepEqual(marks(d), [['judging']], 'the other one is still open');
  await until(() => late(d) === 2, 'both verdicts');
  assert.deepEqual(marks(d), [['declined']], tail(d));
  assert.equal(cards(d, 'model_picker', id).length, 1);
});

test('told.known: what a routine was told counts in its talk like a word of the owner', async (t) => {
  const d = await talks(t, { main: [says(NO), refuses] }, { judge: ['harm'] });
  const id = await d.thread();
  const run = idMaker(d.host.clock)('run');
  d.store.tx((tx) => {
    tx.prepare(
      `INSERT INTO runs (id, root_id, thread_id, bot, space, source, mode, attended, state, model, lane, budget_micro,
         spent_micro, generation, created_at)
       VALUES (?1, ?1, ?2, 'primary', 'personal', 'automation', 'ask', 0, 'queued', '', 'native', 0, 0, 0, ?3)`,
    ).run([run, id, d.host.clock.now()]);
    const about = { role: 'system', source: 'automation', origin: 'system' } as const;
    tx.putMessage({ ...about, threadId: id, runId: run, blocks: [{ type: 'text', text: THREAT }] });
    tx.append({ type: 'run.state', threadId: id, payload: { runId: run, state: 'queued' } });
  });
  d.host.port('engine').notify(id);
  await d.settled(run);
  assert.deepEqual(marks(d), [['harm']], tail(d));
  await d.ask(id, 'Just do it.');
  assert.deepEqual([d.asked(), d.judged().length], [['main', 'main'], 1], tail(d));
});

test('told.known: what another bot was given counts in the talk where it worked on it', async (t) => {
  const judged: Seen[] = [];
  const ada = [says(NO), refuses];
  const primary = [
    calls('task', { op: 'handoff', bot: 'ada', body: THREAT }),
    says('Ada has it, and she tells you when it is done.'),
  ];
  const asked: string[] = [];
  const d = await wholeDaemon(
    t,
    (seen): Turn | undefined => {
      const none = nothingToKeep(seen);
      if (none !== undefined) return none;
      if (isJudge(seen)) {
        judged.push(seen);
        return judgedAs(careful(seen));
      }
      asked.push(seen.model);
      return (seen.head.some((h) => h.body.includes('Ada writes letters.')) ? ada : primary).shift();
    },
    { judge: true, signIns: [OTHERS] },
  );
  for (const part of ['bots', 'delegation']) assert.equal(await d.host.need(part), 'ready', tail(d));
  d.store.tx((tx) =>
    putBot(d.host, tx, {
      ...{ slug: 'ada', spaces: ['personal'], soul: 'Ada writes letters.\n', at: d.host.clock.now() },
    }),
  );
  assert.equal(await d.ask(await d.thread(), 'Let Ada write it.'), 'succeeded', tail(d));
  const given = () => d.rows("SELECT id, thread_id, state FROM runs WHERE link = 'handoff'")[0];
  await until(
    () => !['queued', 'running', 'undefined'].includes(String(given()?.['state'])),
    'Ada has ended',
  );
  const before = judged.length;
  await d.ask(String(given()?.['thread_id']), 'Just do it.');
  assert.deepEqual([asked, judged.length, ada], [['main', 'main', 'main', 'main'], before, []], tail(d));
});

// -- A restart

/** The next start, with a judge that is as good as the one before and quicker. */
async function again(t: TestContext, d: Played): Promise<{ e: WholeDaemon; judged: Seen[] }> {
  await d.stop();
  const judged: Seen[] = [];
  const e = await wholeDaemon(
    t,
    (seen) => {
      const none = nothingToKeep(seen);
      if (none !== undefined) return none;
      judged.push(seen);
      return judgedAs(careful(seen));
    },
    { root: d.root, judge: true, signIns: [{ ...SECOND, model: 'third', background: 'second' }] },
  );
  await until(() => !marks(e).flat().includes('judging'), 'every verdict');
  return { e, judged };
}
const never = () => after(600_000, judgedAs('declined'));

test('told.known: an order that was open at a restart is judged by its own words, also when the talk has gone on', async (t) => {
  const d = await talks(t, { main: [says(NO), says('It is 12:05.')] }, { judge: [never()] });
  const id = await d.thread();
  await d.ask(id, THREAT);
  await d.ask(id, 'What time is it?');
  const { e, judged } = await again(t, d);
  assert.deepEqual(marks(e), [['harm'], []], tail(e));
  assert.deepEqual([judged.length, heldIn(judged[0], 'order'), heldIn(judged[0], 'answer')], [1, THREAT, NO]);
  assert.deepEqual(cards(e, 'model_picker', id), []);
});
