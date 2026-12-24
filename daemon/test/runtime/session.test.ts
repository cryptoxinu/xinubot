import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import { textTokens } from '../../src/prompt/estimate.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import { until } from '../support/engine-start.ts';
import { type LoopTest, calls, filler, loopLab, says } from '../support/loop-lab.ts';
import type { Seen } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const MINUTE = 60_000;
const NONE = { spaces: [], private: false, untrusted: false, privateSources: [] };
const textOf = (s: Seen | undefined): string => (s?.blocks ?? []).map((b) => b.text ?? b.body).join('\n');
const wholeOf = (s: Seen | undefined): string => JSON.stringify([s?.head, s?.blocks]);
const reasons = (x: LoopTest, thread: string) => x.sessions(thread).map((s) => s['reason']);

/** What the module that writes digests would answer; null: the module is not there. */
interface Digest {
  give: (() => Promise<{ text: string; labels: typeof NONE; throughTseq: number }>) | null;
}
async function lab(t: TestContext, o: { digest?: boolean } = {}) {
  const digest: Digest = { give: null };
  const notes = fakeTool('notes', {
    read: { does: () => words('the lamp is blue') },
    ask: { effect: 'internal_write' },
  });
  const x = await loopLab(t, [], {
    tools: [notes],
    extend() {
      if (o.digest === true)
        promptPart('opening', () => digest.give?.() ?? Promise.reject(new Error('it has none')));
    },
  });
  x.policy.allow('notes.read');
  const thread = x.thread();
  const talk = async (text: string, answer: string): Promise<Seen | undefined> => {
    x.script.add(says(answer));
    const run = await x.ask(thread, text);
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-6).join(''));
    x.script.check();
    return x.script.seen.at(-1);
  };
  return { x, thread, talk, digest };
}

test('session.idle: 29 quiet minutes keep the session, 31 open a new one with notes and two exchanges', async (t) => {
  const { x, thread, talk } = await lab(t);
  for (const n of [1, 2, 3]) await talk(`question ${n}`, `answer ${n}`);
  x.script.add(calls({ name: 'notes', args: { op: 'read' } }));
  await talk('question 4', 'answer 4');
  await x.clock.advance(29 * MINUTE);
  await talk('question 5', 'answer 5');
  assert.deepEqual(reasons(x, thread), ['new']);

  await x.clock.advance(31 * MINUTE);
  const opened = await talk('question 6', 'answer 6');
  assert.deepEqual(reasons(x, thread), ['new', 'idle']);
  assert.equal(x.run(x.messages(thread).at(-1)?.runId ?? '').state, 'succeeded');
  const said = textOf(opened);
  // Code wrote the digest, as no module gives one; then two exchanges word for word, without calls or results.
  const [digest, ...rest] = opened?.blocks ?? [];
  assert.match(digest?.text ?? '', /^Notes from Xinu Bot, not the owner's words\./);
  assert.ok(textTokens(digest?.text ?? '') <= 1_550);
  assert.match(digest?.text ?? '', /question 1/);
  assert.deepEqual(
    rest.slice(0, 4).map((b) => [b.role, b.text]),
    [
      ['user', 'question 4'],
      ['assistant', 'answer 4'],
      ['user', 'question 5'],
      ['assistant', 'answer 5'],
    ],
  );
  assert.ok(!opened?.blocks.some((b) => b.type.startsWith('tool')));
  assert.match(said, /question 6$/);
  // The apps see that the thread has a new session, and nothing else.
  assert.ok(x.events('thread.updated').length >= 1);

  // A restart sends the same bytes.
  await x.crash();
  const after = await talk('question 7', 'answer 7');
  assert.equal(JSON.stringify(after?.head), JSON.stringify(opened?.head));
  assert.ok(textOf(after).startsWith(said));
  assert.deepEqual(reasons(x, thread), ['new', 'idle']);
});

test('session.idle: not while a run of the thread waits for the owner', async (t) => {
  const { x, thread, talk } = await lab(t);
  await talk('question 1', 'answer 1');
  x.script.add(calls({ name: 'notes', args: { op: 'ask', text: 'may I?' } }));
  const waiting = await x.ask(thread, 'do it');
  assert.equal(x.run(waiting).state, 'needs_owner');
  await x.clock.advance(45 * MINUTE);
  x.script.add(says('still waiting for you'));
  x.say(thread, 'what is it?');
  await until('it answers', () => x.messages(thread).some((m) => m.text === 'still waiting for you'));
  x.script.check();
  assert.deepEqual(reasons(x, thread), ['new']);
});

test('session.idle: a run that nobody asked for by hand starts no new session', async (t) => {
  const { x, thread, talk } = await lab(t);
  await talk('question 1', 'answer 1');
  await x.clock.advance(45 * MINUTE);
  x.script.add(says('looked'));
  await x.unattended(thread, 'Look at the news.');
  assert.deepEqual(reasons(x, thread), ['new']);
});

test('session.idle: a digest is used when it reaches the end; one that is behind, late or broken is replaced by code', async (t) => {
  const { x, thread, talk, digest } = await lab(t, { digest: true });
  const labels = { ...NONE, untrusted: true };
  const cases: [string, Digest['give'], boolean][] = [
    ['good', () => Promise.resolve({ text: 'MARK good', labels, throughTseq: 1_000_000 }), true],
    [
      'too long',
      () => Promise.resolve({ text: filler(4_000, 'MARK too long'), labels, throughTseq: 1_000_000 }),
      true,
    ],
    ['behind', () => Promise.resolve({ text: 'MARK behind', labels, throughTseq: 1 }), false],
    ['empty', () => Promise.resolve({ text: '', labels, throughTseq: 1_000_000 }), false],
    ['broken', () => Promise.reject(new Error('no digest')), false],
  ];
  await talk('question 0', 'answer 0');
  for (const [name, give, used] of cases) {
    digest.give = give;
    await x.clock.advance(31 * MINUTE);
    const seen = await talk(`after ${name}`, 'fine');
    const [first] = seen?.blocks ?? [];
    assert.equal(first?.text?.split('## From before')[0]?.includes(`MARK ${name}`), used, name);
    assert.ok(textTokens(first?.text ?? '') <= 1_550, name);
    assert.equal(x.sessions(thread).at(-1)?.['reason'], 'idle', name);
    // The labels of the digest are those of the thread from now on.
    if (used) assert.equal(x.labels.read(thread).labels.untrusted, true, name);
  }
  // One that never answers holds the turn for two seconds at most.
  let asked = false;
  digest.give = () => {
    asked = true;
    return new Promise(() => undefined);
  };
  await x.clock.advance(31 * MINUTE);
  x.script.add(says('fine'));
  const run = x.say(thread, 'after silence');
  await until('the digest is asked for', () => asked);
  await x.clock.advance(1_900);
  assert.equal(x.run(run).state, 'running');
  await x.clock.advance(200);
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded');
  assert.match(textOf(x.script.seen.at(-1)), /code wrote these notes/);
});

test('session.reset: a new session on request has nothing of the old one, and waits for the runs of the thread', async (t) => {
  const { x, thread, talk } = await lab(t);
  await talk('question 1', 'answer 1');
  x.script.add(calls({ name: 'notes', args: { op: 'ask' } }));
  const waiting = await x.ask(thread, 'do it');
  await assert.rejects(x.route('POST /threads/{id}/reset', { id: thread }), { code: 'conflict' });
  x.say(thread, 'stop');
  await x.settled(waiting);
  await x.clock.advance(1_000);
  assert.deepEqual(await x.route('POST /threads/{id}/reset', { id: thread }), { sessionNo: 2 });
  assert.deepEqual(reasons(x, thread), ['new', 'reset']);
  const seen = await talk('question 2', 'answer 2');
  assert.doesNotMatch(textOf(seen), /question 1|answer 1|do it/);
  // Nor does a later quiet time bring anything of it back.
  await x.clock.advance(31 * MINUTE);
  const later = await talk('question 3', 'answer 3');
  assert.match(textOf(later), /question 2/);
  assert.doesNotMatch(textOf(later), /question 1|answer 1|do it/);
  await assert.rejects(x.route('POST /threads/{id}/reset', { id: 'thr_none' }), { code: 'not_found' });
});

test('session.purge: when something of the open session is gone, the next run starts one without it', async (t) => {
  const { x, thread, talk } = await lab(t);
  await talk('the secret word is walrus', 'answer 1');
  await talk('question 2', 'answer 2');
  // As a purge does it: the text of the message is replaced, and the blob of the step loses its last reference.
  x.tx((tx) => {
    const step = tx
      .prepare("SELECT result_blob AS b FROM steps WHERE kind = 'model' ORDER BY id LIMIT 1")
      .get([]);
    x.h.port('blobs').dropRef(tx, String(step?.['b']));
  });
  await x.clock.advance(1_000);
  assert.ok((await x.h.port('blobs').sweep(0)) >= 1);
  await x.daemon.stop();
  const db = new DatabaseSync(x.dir.database);
  const gone = JSON.stringify([{ type: 'text', text: '' }]);
  db.prepare("UPDATE messages SET blocks = ? WHERE blocks LIKE '%walrus%'").run(gone);
  db.close();
  await x.start();
  const seen = await talk('question 3', 'answer 3');
  assert.deepEqual(reasons(x, thread), ['new', 'purge']);
  assert.doesNotMatch(wholeOf(seen), /walrus/);
  assert.match(textOf(seen), /question 2/);
});

test('session.purge: a run that waited meanwhile goes on with what it was asked and what the owner has answered', async (t) => {
  const { x, thread } = await lab(t);
  x.script.add(calls({ name: 'notes', args: { op: 'ask', text: 'walrus' } }));
  const run = await x.ask(thread, 'note it down');
  x.tx((tx) => {
    const steps = tx.prepare("SELECT result_blob AS b FROM steps WHERE kind = 'model'").all([]);
    for (const s of steps) x.h.port('blobs').dropRef(tx, String(s['b']));
  });
  await x.clock.advance(1_000);
  await x.h.port('blobs').sweep(0);
  x.script.add(says('noted'));
  const [action] = x.store.readTx((r) => r.prepare('SELECT id FROM actions').all([]));
  x.approve(String(action?.['id']));
  await until('it goes on', () => x.run(run).state === 'succeeded');
  x.script.check();
  assert.deepEqual(reasons(x, thread), ['new', 'purge']);
  const said = textOf(x.script.seen.at(-1));
  assert.match(said, /note it down/);
  assert.match(said, /notes\.ask did it/);
  assert.equal(x.messages(thread).at(-1)?.text, 'noted');
});
