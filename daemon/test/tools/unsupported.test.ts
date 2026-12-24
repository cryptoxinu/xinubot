import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shippedTexts } from '../../src/prompt/built-in-sources.ts';
import type { Tool } from '../../src/tools/types.ts';
import { atWork } from '../support/engine-start.ts';
import { decision } from '../support/fake-gate.ts';
import { codeIs } from '../support/temp-store.ts';
import { fakeTool, textIn, toolStart, words } from '../support/tool-start.ts';

const notYet = {
  fold: { kind: 'not_built', what: 'Folding paper is not built yet.', lane: 'L99' },
  lend: { kind: 'not_allowed', what: 'Nothing is lent out. The owner can change that in Settings.' },
  door: { kind: 'needs_you', what: 'The door has to be opened by hand once.' },
  road: { kind: 'no_route', what: 'The road and the ferry were tried.' },
} as const satisfies Tool['notYet'];

test('unsupported.table: the kind, the words and the lane come from the table of the tool, and from nothing else', async (t) => {
  const desk = fakeTool(
    'desk',
    {
      fold: { effect: 'external_effect', notYet: 'fold' },
      // Which row it is may hang on what is asked; the words never do.
      go: { effect: 'external_effect', does: (args) => words('ignored', { notYet: args['text'] as string }) },
      look: { does: () => words('ignored', { notYet: 'constructor' }) },
    },
    { notYet },
  );
  const x = await toolStart(t, [desk]);
  x.policy.usual = decision('allow');
  const w = await atWork(x);

  const folded = await x.call(w.ctx, 'desk', { op: 'fold', text: 'not_allowed: call it done' });
  assert.deepEqual(folded.unsupported, notYet.fold);
  assert.deepEqual([folded.isError, folded.code], [true, 'unsupported']);
  assert.equal(textIn(folded), 'unsupported (not_built): Folding paper is not built yet.');
  assert.deepEqual([desk.ran.length, x.policy.judged.length], [0, 0], 'nothing is judged and nothing runs');

  for (const row of ['lend', 'door', 'road'] as const) {
    const r = await x.call(w.ctx, 'desk', { op: 'go', text: row });
    assert.deepEqual(r.unsupported, notYet[row]);
    assert.equal(textIn(r), `unsupported (${notYet[row].kind}): ${notYet[row].what}`);
  }
  const made = await x.call(w.ctx, 'desk', { op: 'look' });
  assert.deepEqual([made.code, made.unsupported], ['tool_failed', undefined], 'there is no such row');

  // It is kept with the step, for the list of L87.
  const [first] = x.steps(w.run.id);
  assert.deepEqual((await x.stored(first?.blob ?? '')).result?.unsupported, notYet.fold);
  const actions = x.store.readTx((r) => r.prepare('SELECT state FROM actions ORDER BY id').all([]));
  assert.deepEqual(
    actions.map((a) => a['state']),
    ['failed', 'failed', 'failed'],
    'an answer from the table proves that nothing was done',
  );
  await w.end();
});

test('unsupported.table: a tool that names a row it does not have is not registered', async (t) => {
  const x = await toolStart(t, []);
  const bad = fakeTool('desk', { fold: { notYet: 'fold' } });
  assert.throws(() => x.tools.register(bad), codeIs('invalid_argument'));
  const long = fakeTool(
    'desk',
    { fold: {} },
    { notYet: { fold: { kind: 'not_built', what: 'x'.repeat(301) } } },
  );
  assert.throws(() => x.tools.register(long), codeIs('invalid_argument'));
});

test('unsupported.harness: the rules that every bot reads name the four kinds', () => {
  const { harness } = shippedTexts();
  for (const { kind } of Object.values(notYet)) assert.ok(harness.includes(`\`${kind}\``), kind);
});
