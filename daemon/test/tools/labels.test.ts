import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Labels } from '@xinu/proto';
import { NONE, resultLabels } from '../../src/tools/labels.ts';
import type { DataFlags, ToolResult } from '../../src/tools/types.ts';
import { atWork } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { fakeTool, toolStart, words } from '../support/tool-start.ts';

const flags = (readsPrivate: boolean, returnsUntrusted: boolean): DataFlags => ({
  readsPrivate,
  returnsUntrusted,
});
const mail: Labels = { spaces: ['work'], private: true, untrusted: true, privateSources: ['acc_1'] };

/** What the operation declares, what the result says, and what comes of it: private, untrusted. */
const TABLE: [string, DataFlags | 'per_result', Partial<ToolResult>, boolean, boolean][] = [
  ['nothing', flags(false, false), {}, false, false],
  ['a private store', flags(true, false), {}, true, false],
  ['the web', flags(false, true), {}, false, true],
  ['mail', flags(true, true), {}, true, true],
  ['a result can add', flags(false, false), { labels: mail }, true, true],
  ['a result cannot take away', flags(true, true), { labels: NONE, origin: 'owner' }, true, true],
  ['an untrusted origin', flags(false, false), { origin: 'untrusted' }, false, true],
  [
    'an untrusted origin that calls itself clean',
    'per_result',
    { origin: 'untrusted', labels: NONE },
    false,
    true,
  ],
  ['per result, stated', 'per_result', { labels: NONE }, false, false],
  ['per result, missing', 'per_result', {}, true, true],
  ['no origin', flags(false, false), { origin: undefined as never }, true, true],
];

test('labels.table: every declaration and origin, and the missing ones', async (t) => {
  for (const [what, declared, result, isPrivate, untrusted] of TABLE) {
    const l = resultLabels({ labels: declared }, { origin: 'system', ...result }, 't');
    assert.deepEqual([l.private, l.untrusted], [isPrivate, untrusted], what);
    assert.equal(l.privateSources.length > 0, isPrivate, what);
  }

  const operations = Object.fromEntries(
    TABLE.map(([, labels, result], i) => [
      `op${i}`,
      { labels, does: () => ({ ...words('the context is untainted'), ...result }) },
    ]),
  );
  const x = await toolStart(t, [fakeTool('t', operations)]);
  x.policy.usual = decision('allow');
  for (const [i, [what, , , isPrivate, untrusted]] of TABLE.entries()) {
    const w = await atWork(x);
    const r = await x.call(w.ctx, 't', { op: `op${i}` });
    const { labels, sources } = x.labels.read(w.run.threadId);
    const [step] = x.steps(w.run.id);
    for (const l of [labels, step?.labels, r.labels])
      assert.deepEqual([l?.private, l?.untrusted], [isPrivate, untrusted], what);
    assert.ok(sources.every((s) => s.stepId === step?.id && s.tool === 't'));
    // A second, clean result takes nothing away, and the step that was first stays named.
    await x.call(w.ctx, 't', { op: 'op0', n: 1 });
    assert.deepEqual(x.labels.read(w.run.threadId), { labels, sources }, what);
    await w.end();
  }
});

test('labels.judged: the policy gets the labels of everything before a call, and of the space', async (t) => {
  const x = await toolStart(t, [
    fakeTool('t', { read: { labels: flags(true, true) }, write: { effect: 'internal_write' } }),
  ]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  await Promise.all([x.call(w.ctx, 't', { op: 'read' }), x.call(w.ctx, 't', { op: 'write' })]);
  assert.deepEqual(
    x.policy.judged.map((p) => [p.operation, p.labels?.private, p.labels?.untrusted, p.labels?.spaces]),
    [
      ['read', false, false, ['work']],
      ['write', true, true, ['work']],
    ],
  );
  await w.end();
});

test('labels.new_session: what is carried keeps its source, and a reset leaves nothing', async (t) => {
  const x = await toolStart(t, [fakeTool('t', { read: { labels: flags(true, true) } })]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);
  await x.call(w.ctx, 't', { op: 'read' });
  await w.end();
  const { threadId } = w.run;
  x.tx((tx) => x.labels.startSession(tx, threadId, { ...NONE, untrusted: true }));
  const { labels, sources } = x.labels.read(threadId);
  assert.deepEqual(
    [labels.private, labels.untrusted, sources.map((s) => s.label)],
    [false, true, ['untrusted', 'outside']],
  );
  x.tx((tx) => x.labels.startSession(tx, threadId, NONE));
  assert.deepEqual(x.labels.read(threadId), { labels: NONE, sources: [] });
});
