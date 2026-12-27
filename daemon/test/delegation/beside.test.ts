import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MessageRecord } from '@xinu/proto';
import { FakeClock } from '../support/fake-clock.ts';
import { active, kitchen, latest, slowly, times, words } from '../support/kitchen.ts';
import { textOf } from '../support/loop-lab.ts';
import { until } from '../support/model-lab.ts';
import type { Turn } from '../support/scripted-provider/script.ts';
import { POSTS, posting, says } from '../support/strangers.ts';
import { NO_LABELS } from '../support/temp-store.ts';

// A question beside the work (W35), through the whole daemon.

const WORK = 'Plan the dinner for Friday.';
const ASKED = 'How long does rice take?';

/** The bot of the talk is at work and stands still until `goesOn`. */
async function atWork(
  t: TestContext,
  o: { host?: Turn[]; chef?: Turn[]; tools?: ReturnType<typeof posting>[] } = {},
) {
  const clock = new FakeClock();
  const { host = [], ...more } = o;
  const x = await kitchen(t, {
    host: [slowly(1_000, 'The plan is ready.'), ...host],
    ...more,
    modelClock: clock,
  });
  const { d, thread } = x;
  const job = (await d.phone.send(thread, WORK))['runId'] as string;
  await until('the bot is at work', () => x.hosts().length === 1);
  const stateOf = (run: string): unknown => d.rows('SELECT state FROM runs WHERE id = ?', run)[0]?.['state'];
  return {
    ...{ x, d, thread, job, stateOf },
    /** Asks beside the work, and gives the run that answers. */
    asks: async (text = ASKED, about: JsonObject = { beside: true }): Promise<string> =>
      (await d.phone.send(thread, text, about))['runId'] as string,
    goesOn: async (): Promise<void> => {
      await clock.advance(1_000);
      await until('all is over', () => active(d).length === 0);
    },
    record: async (id: unknown): Promise<MessageRecord | undefined> =>
      (await d.phone.snapshot()).messages.find((m) => m.id === id),
  };
}

test('beside.answered: a question beside the work is answered while that goes on, and the work never reads it', async (t) => {
  const { x, d, thread, job, asks, stateOf, goesOn, record } = await atWork(t, {
    host: [says('Twenty minutes.'), says('You are welcome.'), says('Yes.')],
  });
  const side = await asks();
  assert.notEqual(side, job);
  assert.equal(await d.settled(side), 'succeeded', latest(d));
  assert.equal(stateOf(job), 'running', 'it was not stopped');

  const asked = textOf(x.hosts()[1]);
  for (const part of [`Owner: ${WORK}`, 'It has used no tool yet', ASKED])
    assert.ok(asked.includes(part), part);
  const [answer, ...more] = await x.guests();
  assert.deepEqual(more, []);
  assert.deepEqual([answer?.role, answer?.guest, words(answer)], ['peer', 'primary', 'Twenty minutes.']);
  const [question] = d.rows("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'", side);
  assert.equal(answer?.asked, question?.['id'], 'the app can put the two together');
  // Live and in the snapshot the message says how it was asked.
  await d.phone.sync();
  const live = d.phone
    .applied()
    .flatMap((e) => (e.type === 'message.created' ? [e.payload.message] : []))
    .find((m) => m.id === question?.['id']);
  const saved = await record(question?.['id']);
  assert.deepEqual([live?.beside, live?.runId, saved?.beside, saved?.runId], [true, side, true, side]);

  await goesOn();
  assert.equal(stateOf(job), 'succeeded', latest(d));
  assert.equal(x.hosts().length, 2, 'the work was asked no second time');

  // The next word brings the question with its answer, once, in the order in which they were said.
  await d.ask(thread, 'Thank you.');
  const next = textOf(x.hosts()[2]);
  const places = ['beside your work the owner asked', ASKED, 'Twenty minutes.', 'Thank you.'].map((s) =>
    next.indexOf(s),
  );
  assert.ok(
    places.every((n, i) => n >= 0 && n > (places[i - 1] ?? -1)),
    `${places.join()}: ${next}`,
  );
  await d.ask(thread, 'Good night.');
  assert.deepEqual(
    [times(textOf(x.hosts()[3]), ASKED), times(textOf(x.hosts()[3]), 'Twenty minutes.')],
    [1, 1],
  );
});

test('beside.alone: the question has its own money, and neither ends with the other', async (t) => {
  const { x, d, job, asks, stateOf, goesOn } = await atWork(t, {
    host: [slowly(1_000, 'Too late.'), slowly(1_000, 'Twenty minutes.')],
  });
  const left = (): number => d.store.readTx((r) => d.host.port('linkedRuns').left(r, job));
  const before = left();
  await d.phone.resume();
  const sent = await d.phone.send(x.thread, ASKED, { beside: true });
  const first = sent['runId'] as string;
  await until('the question is asked', () => x.hosts().length === 2);
  const [row] = d.rows('SELECT root_id, parent_id, budget_micro FROM runs WHERE id = ?', first);
  assert.deepEqual([row?.['root_id'], row?.['parent_id']], [first, job]);
  assert.ok(Number(row?.['budget_micro']) > 0);
  assert.equal(left(), before, 'nothing of what the work may spend goes to it');

  // There is no announcement when the same bot answers. Stop has only the events so far.
  await until('the phone sees the side run', () =>
    d.phone.applied().some((e) => e.type === 'run.state' && e.payload.runId === first),
  );
  d.phone.drop();
  const events = d.phone.applied();
  const created = events.find((e) => e.seq === sent['seq']);
  assert.ok(created?.type === 'message.created');
  const question = created.payload.message;
  assert.equal(question.id, sent['messageId']);
  assert.equal(question.beside, true);
  assert.equal(question.runId, first);
  const [stored] = d.rows(
    "SELECT json_extract(payload, '$.message.runId') AS id FROM events WHERE seq = ?",
    created.seq,
  );
  assert.equal(stored?.['id'], null, 'the stored event is not a Stop command');
  const queued = events.find(
    (e) => e.type === 'run.state' && e.payload.runId === question.runId && e.payload.state === 'queued',
  );
  assert.ok(queued && queued.seq > created.seq && queued.threadId !== x.thread);
  await d.phone.change('POST', `/runs/${question.runId}/cancel`, {});
  await until('the question is over', () => stateOf(first) === 'cancelled');
  assert.equal(stateOf(job), 'running');

  const second = await asks();
  await until('the second is asked', () => x.hosts().length === 3);
  await d.phone.change('POST', `/runs/${job}/cancel`, {});
  await until('the work is over', () => stateOf(job) === 'cancelled');
  assert.equal(stateOf(second), 'running');
  await goesOn();
  assert.equal(stateOf(second), 'succeeded', latest(d));
  assert.deepEqual((await x.guests()).map(words), [
    'Chief of staff was stopped before it had an answer.',
    'Twenty minutes.',
  ]);
});

test('beside.stop: the word stop ends the work and what was asked beside it', async (t) => {
  const { x, d, job, asks, stateOf } = await atWork(t, { host: [slowly(1_000, 'Too late.')] });
  const side = await asks();
  await until('the question is asked', () => x.hosts().length === 2);
  await d.phone.send(x.thread, 'Stop');
  await until('all is over', () => active(d).length === 0);
  assert.deepEqual([stateOf(job), stateOf(side)], ['cancelled', 'cancelled']);
});

test('beside.none: with nothing at work it is a message like any other, and without the mark it is a word to the work', async (t) => {
  const { x, d, thread, job, asks, goesOn } = await atWork(t, { host: [says('Six.'), says('Rice.')] });
  assert.equal(await asks('We are six.', {}), job);
  await goesOn();
  const run = (await d.phone.send(thread, ASKED, { beside: true }))['runId'] as string;
  assert.equal(await d.settled(run), 'succeeded', latest(d));
  const [row] = d.rows('SELECT thread_id, link FROM runs WHERE id = ?', run);
  assert.deepEqual([row?.['thread_id'], row?.['link']], [thread, null]);
  assert.deepEqual(await x.guests(), []);
});

test('beside.reads: what answers beside the work can only read', async (t) => {
  const { x, d, asks, goesOn } = await atWork(t, {
    host: [POSTS, says('I may not post here.')],
    tools: [posting()],
  });
  assert.equal(await d.settled(await asks('Post the menu.')), 'succeeded', latest(d));
  assert.deepEqual(d.rows('SELECT 1 FROM actions'), []);
  assert.equal(words((await x.guests()).at(-1)), 'I may not post here.');
  await goesOn();
});

test('beside.called: a bot that is called while the one of the talk is at work comes at once, and the work reads nothing of it', async (t) => {
  const { x, d, thread, job, asks, stateOf, goesOn } = await atWork(t, {
    host: [says('It is planned.')],
    chef: [says('Make a risotto.')],
  });
  const run = await asks('@Chef, what do I cook?', {});
  assert.equal(await d.settled(run), 'succeeded', latest(d));
  assert.deepEqual([stateOf(job), x.hosts().length, x.chefs().length], ['running', 1, 1]);
  assert.deepEqual(
    (await x.guests()).map((m) => [m.guest, words(m)]),
    [
      ['chef', 'Chef was called into this talk.'],
      ['chef', 'Make a risotto.'],
    ],
  );
  await goesOn();
  assert.equal(x.hosts().length, 1);
  await d.ask(thread, 'Good.');
  assert.match(textOf(x.hosts()[1]), /and called Chef for it.*what do I cook\?.*Make a risotto\./s);
});

test('beside.cannot: when the one that is called cannot come, the talk says why and its own bot answers beside the work', async (t) => {
  const { x, d, thread, job, asks, stateOf, goesOn } = await atWork(t, { host: [says('In May.')] });
  const run = await asks('@Clerk, when does the contract end?', {});
  assert.equal(await d.settled(run), 'succeeded', latest(d));
  assert.equal(stateOf(job), 'running');
  const said = d.rows("SELECT blocks FROM messages WHERE thread_id = ? AND role = 'system'", thread);
  assert.match(JSON.stringify(said), /Clerk does not work in this space/);
  assert.deepEqual(
    (await x.guests()).map((m) => [m.guest, words(m)]),
    [['primary', 'In May.']],
  );
  await goesOn();
  assert.equal(x.hosts().length, 2);
});

test('beside.forgotten: with the question goes what each who was called with it had read', async (t) => {
  const { d, asks, goesOn } = await atWork(t, { chef: [says('Soup.')] });
  const run = await asks('@Baker and @Chef, what is there for Philippa?', {});
  await d.settled(run);
  await goesOn();
  const [question] = d.rows("SELECT id FROM messages WHERE run_id = ? AND role = 'owner'", run);
  const folder = join(d.root, 'blobs');
  const holding = (): number =>
    readdirSync(folder).filter((f) => readFileSync(join(folder, f), 'latin1').includes('Philippa')).length;
  assert.ok(holding() >= 2);
  const both = d.rows("SELECT id FROM runs WHERE bot IN ('baker', 'chef')").map((r) => String(r['id']));
  assert.equal(both.length, 2);
  // What each looked up for it names it too.
  d.store.tx((tx) => {
    for (const [i, id] of both.entries())
      tx.prepare(
        `INSERT INTO recall_log (id, run_id, query, gated, items, tokens, origin, labels, created_at)
         VALUES (?, ?, 'Philippa', 0, '[]', 0, 'owner', ?, 1)`,
      ).run([`rcl_${String(i).padStart(26, '0')}`, id, JSON.stringify(NO_LABELS)]);
  });
  const refs = [String(question?.['id'])];
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  await until('the purge', () => d.rows("SELECT 1 FROM memory_audit WHERE op = 'purge_done'").length > 0);
  assert.equal(holding(), 0);
  assert.deepEqual(d.rows("SELECT 1 FROM recall_log WHERE query LIKE '%Philippa%'"), []);
});
