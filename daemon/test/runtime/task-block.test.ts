import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { TASK_TOKENS } from '../../src/prompt/built-in-sources.ts';
import { bytesFor } from '../../src/prompt/estimate.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import { queueRun, until } from '../support/engine-start.ts';
import {
  BACKGROUND,
  type LoopTest,
  MAIN,
  calls,
  filler,
  loopLab,
  says,
  textOf,
} from '../support/loop-lab.ts';
import type { Seen, Turn } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';

// The owner's rules for a job, in the newest part of every request of its run (R-376, R-388).

const NONE: Labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
const PRIVATE: Labels = { spaces: ['work'], private: true, untrusted: false, privateSources: ['a task'] };
const HEAD = 'Notes from Xinu Bot, the task block. The rules of the owner for this job:\n';
const RULE = 'never book';
const LOG = says('## Goal\n- 2027-01-15 08:00: a trip');
const read = (n: number): Turn => calls({ name: 'desk', args: { op: 'read', n } });

/** The task blocks of a request, as they went out. */
const blocksOf = (s: Seen | undefined): string[] =>
  (s?.blocks ?? []).flatMap((b) => (b.text?.startsWith(HEAD) === true ? [b.text] : []));

interface Give {
  /** What the owner of the block answers. */
  task: (runId: string) => string | Promise<string>;
  labels: Labels;
  /** For which runs it was asked, each time. */
  asked: string[];
}
async function lab(t: TestContext) {
  const give: Give = {
    // It counts, so that one that is built again does not read the same.
    task: (runId) => `${RULE}, says ${runId} (${give.asked.length}) ${filler(300, 'rule')}`,
    ...{ labels: NONE, asked: [] },
  };
  const large = '\u20ac'.repeat(14_000);
  const children: string[] = [];
  const desk = fakeTool('desk', {
    read: { does: ({ n }) => words(Number(n) < 100 ? `page ${JSON.stringify(n)}` : large) },
    help: {
      ...{ effect: 'internal_write', waits: true },
      does: (_args, ctx) => {
        const { threadId } = x.run(ctx.runId);
        const child = x.tx((tx) => x.childThread(tx, threadId));
        const id = queueRun(x, { thread: child, parent: ctx.runId });
        const about = { role: 'system', source: 'automation', origin: 'system' } as const;
        const blocks = [{ type: 'text' as const, text: 'Look at the other site.' }];
        x.tx((tx) => tx.putMessage({ ...about, threadId: child, runId: id, blocks }));
        x.e.notify(child);
        children.push(id);
        return Promise.resolve(words('', { wait: { needs: 'child', expiresAt: 9e12 } }));
      },
    },
    save: { effect: 'internal_write', flush: true },
    /** Nothing allows it, so the owner is asked. */
    ask: { effect: 'internal_write' },
  });
  const x: LoopTest = await loopLab(t, [], {
    models: [MAIN, BACKGROUND].map((m) => ({ ...m, tokensPerByte: 1 / 3.5 })),
    tools: [desk],
    extend() {
      promptPart('volatile', () => Promise.resolve({ recall: 'likes tea', labels: NONE }), ['recall']);
      promptPart(
        'volatile',
        async ({ runId }) => {
          give.asked.push(runId);
          return { task: await give.task(runId), labels: give.labels };
        },
        ['task'],
      );
    },
  });
  x.policy.allow('desk.read', 'desk.help', 'desk.save');
  return { x, give, thread: x.thread(), children };
}

test('task_block.same: byte for byte in every request of a run, through a child, a restart and a compaction', async (t) => {
  const { x, give, thread, children } = await lab(t);
  x.script.add(
    ...[read(1), calls({ name: 'desk', args: { op: 'help' } })],
    ...[read(2), says('The other site has none.')], // the child
    read(3),
    { events: [{ stall_ms: 60_000 }, { stop: 'end' }] },
  );
  const run = x.say(thread, 'Find the trip.');
  await until('the answer that breaks off', () => x.script.seen.length === 6);
  x.script.add(...[100, 101, 102, 103, 104, 105, 106, 107].map(read));
  // One turn that saves notes, and the notes of the background model.
  x.script.add(says('nothing'), LOG, says('found'));
  await x.crash();
  await x.settled(run);
  assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
  x.script.check();
  assert.deepEqual(
    x.sessions(thread).map((s) => s['reason']),
    ['new', 'compaction'],
  );

  const [child = ''] = children;
  const { seen } = x.script;
  const aside = seen.filter((s) => s.model === 'background');
  assert.equal(aside.length, 2);
  for (const s of aside) assert.doesNotMatch(JSON.stringify(s), new RegExp(RULE), 'nobody shortens it');
  const [own, helpers] = [
    seen.filter((s) => s.model === 'main' && !textOf(s).includes('Look at the other site.')),
    seen.filter((s) => textOf(s).includes('Look at the other site.')),
  ];
  assert.deepEqual([own.length, helpers.length], [13, 2]);
  for (const [of, id] of [
    [own, run],
    [helpers, child],
  ] as const) {
    const [first = ''] = blocksOf(of[0]);
    assert.ok(first.startsWith(`${HEAD}${RULE}, says ${id} (`));
    for (const [i, s] of of.entries()) assert.deepEqual(blocksOf(s), [first], `request ${i + 1} of ${id}`);
  }
  assert.deepEqual(give.asked, [run, child], 'it is built once for each run');
  // After the clock line, before what is recalled and before the words of the owner.
  const all = textOf(seen[0]);
  const at = ['Now: ', HEAD, 'likes tea', 'Find the trip.'].map((s) => all.indexOf(s));
  assert.ok(
    at.every((n, i) => n >= 0 && n > (at[i - 1] ?? -1)),
    at.join(),
  );
});

test('task_block.purge: a run whose conversation was purged while it waited goes on under its rules', async (t) => {
  const { x, thread, give } = await lab(t);
  x.script.add(calls({ name: 'desk', args: { op: 'ask' } }));
  const run = await x.ask(thread, 'Find the trip.');
  assert.equal(x.run(run).state, 'needs_owner');
  x.tx((tx) => {
    const steps = tx.prepare("SELECT result_blob AS b FROM steps WHERE kind = 'model'").all([]);
    for (const s of steps) x.h.port('blobs').dropRef(tx, String(s['b']));
  });
  await x.clock.advance(1_000);
  await x.h.port('blobs').sweep(0);
  x.script.add(read(1), says('done'));
  const [action] = x.store.readTx((r) => r.prepare('SELECT id FROM actions').all([]));
  x.approve(String(action?.['id']));
  await until('it goes on', () => x.run(run).state === 'succeeded');
  const after = x.script.seen.slice(1).map(blocksOf);
  assert.equal(after.length, 2);
  assert.match(after[0]?.[0] ?? '', new RegExp(`${RULE}, says ${run}`));
  assert.deepEqual(after[1], after[0]);
  assert.deepEqual(give.asked, [run, run]);
});

test('task_block.labels: where the rules come from counts for the conversation', async (t) => {
  const { x, give, thread } = await lab(t);
  give.labels = PRIVATE;
  x.script.add(says('ok'));
  await x.ask(thread, 'Find the trip.');
  const { labels } = x.labels.read(thread);
  assert.deepEqual([labels.private, labels.privateSources], [true, ['a task']]);
});

test('task_block.refused: rules that are too long or cannot be had stop the run before its first request', async (t) => {
  const { x, give, thread } = await lab(t);
  const most = 'x'.repeat(bytesFor(TASK_TOKENS));
  const cases: [string, Give['task'], RegExp | null][] = [
    ['the most there may be', () => most, null],
    ['one more', () => `${most}xxxx`, /take 470\d tokens, and at most 4700 may be/],
    ['an error', () => Promise.reject(new Error('no such row')), /could not be read/],
    ['no answer', () => new Promise<string>(() => undefined), /could not be read/],
  ];
  for (const [name, task, refused] of cases) {
    give.task = task;
    const [before, asked] = [x.script.seen.length, give.asked.length];
    if (refused === null) x.script.add(says('ok'));
    const run = x.say(thread, name);
    await until('it is asked', () => give.asked.length > asked);
    if (name === 'no answer') await x.clock.advance(5_000);
    await x.settled(run);
    if (refused === null) {
      assert.equal(blocksOf(x.script.seen.at(-1))[0], HEAD + most, 'whole');
      continue;
    }
    assert.deepEqual([x.run(run).state, x.run(run).stateReason], ['failed', 'task_rules'], name);
    assert.equal(x.script.seen.length, before, name);
    assert.match(x.messages(thread).at(-1)?.text ?? '', refused, name);
  }
  // What was asked meanwhile is still there for the next run.
  give.task = () => '';
  x.script.add(says('ok'));
  await x.ask(thread, 'and now?');
  assert.match(textOf(x.script.seen.at(-1)), /no answer[^]*and now\?/);
});
