/**
 * LN-29: when the native lane takes over a history the plan lane wrote, `splitResults` must put each tool result
 * directly behind the entry that holds its OWN call — not behind the entry the result happened to sit in (an approved
 * send records its result in a later "Sent it." turn) — and a call must keep exactly one result: a later real result
 * replaces an earlier "still waiting" placeholder. A request with a call out of order, or a call with two results, is
 * refused by the vendors' rules, so these guards fail with the old split.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Entry,
  splitResults,
  part,
  resultPart,
  textPart,
  userEntry,
} from '../../src/runtime/history.ts';
import { NONE } from '../../src/tools/labels.ts';

const call = (id: string, name = 'post'): Entry => ({
  role: 'assistant',
  parts: [part('bot', { type: 'tool_call', id, name, args: {} }, NONE)],
});
const result = (callId: string, text: string): Entry['parts'][number] =>
  resultPart(callId, { content: [{ type: 'text', text }], labels: NONE });

/** The callIds of every tool_result in the entries, in order. */
const resultIds = (entries: readonly Entry[]): string[] =>
  entries.flatMap((e) => e.parts.flatMap((p) => (p.block.type === 'tool_result' ? [p.block.callId] : [])));
/** The index of the entry holding the tool_call `id`, and of the first tool_result for `callId`. */
const callIndex = (entries: readonly Entry[], id: string): number =>
  entries.findIndex((e) => e.parts.some((p) => p.block.type === 'tool_call' && p.block.id === id));
const resultIndex = (entries: readonly Entry[], callId: string): number =>
  entries.findIndex((e) => e.parts.some((p) => p.block.type === 'tool_result' && p.block.callId === callId));

test('split.behind_own_call: an approved send’s result lands behind its call, not behind the later "Sent it."', () => {
  // Turn 1 made the call; the owner wrote while the approval waited; turn 2 said "Sent it." and carried the result.
  const history: Entry[] = [
    userEntry(textPart('owner', 'Tell them.', NONE)),
    call('step1:plan:1'),
    userEntry(textPart('owner', 'Any update?', NONE)),
    {
      role: 'assistant',
      parts: [textPart('bot', 'Sent it.', NONE), result('step1:plan:1', 'delivered')],
    },
  ];
  const out = splitResults(history);
  // Exactly one result for the call.
  assert.deepEqual(resultIds(out), ['step1:plan:1'], 'the call keeps exactly one result');
  // The result sits in the entry directly after the call, and before the "Sent it." text.
  const cAt = callIndex(out, 'step1:plan:1');
  assert.equal(resultIndex(out, 'step1:plan:1'), cAt + 1, 'the result is directly behind its own call');
  const saidAt = out.findIndex((e) =>
    e.parts.some((p) => p.block.type === 'text' && p.block.text === 'Sent it.'),
  );
  assert.ok(
    resultIndex(out, 'step1:plan:1') < saidAt,
    'the result comes before "Sent it.", as a vendor requires',
  );
});

test('split.dedup_still_waiting: a later real result replaces an earlier "still waiting" placeholder', () => {
  const history: Entry[] = [
    userEntry(textPart('owner', 'Tell them.', NONE)),
    call('step1:plan:1'),
    { role: 'assistant', parts: [result('step1:plan:1', 'still waiting for the owner')] },
    { role: 'assistant', parts: [textPart('bot', 'Sent it.', NONE), result('step1:plan:1', 'delivered')] },
  ];
  const out = splitResults(history);
  assert.deepEqual(resultIds(out), ['step1:plan:1'], 'only one result survives — no double id');
  const only = out.flatMap((e) =>
    e.parts.flatMap((p) => (p.block.type === 'tool_result' ? [p.block.content] : [])),
  )[0];
  assert.deepEqual(only, [{ type: 'text', text: 'delivered' }], 'the real result replaces "still waiting"');
});

test('split.distinct_sends: two sends in one run keep distinct ids and one result each', () => {
  // Two sends, each its own step id (LN-29: ids are built from the step, so an approval’s counter reset cannot collide).
  const history: Entry[] = [
    call('step1:plan:1'),
    { role: 'assistant', parts: [textPart('bot', 'First sent.', NONE), result('step1:plan:1', 'one')] },
    call('step2:plan:1'),
    { role: 'assistant', parts: [textPart('bot', 'Second sent.', NONE), result('step2:plan:1', 'two')] },
  ];
  const out = splitResults(history);
  assert.deepEqual(
    resultIds(out),
    ['step1:plan:1', 'step2:plan:1'],
    'each send has one result, ids distinct',
  );
  assert.equal(resultIndex(out, 'step1:plan:1'), callIndex(out, 'step1:plan:1') + 1);
  assert.equal(resultIndex(out, 'step2:plan:1'), callIndex(out, 'step2:plan:1') + 1);
});

test('split.idempotent: a native-written history (results already behind calls) is unchanged', () => {
  const native: Entry[] = [
    call('step1:plan:1'),
    userEntry(result('step1:plan:1', 'delivered')),
    { role: 'assistant', parts: [textPart('bot', 'Sent it.', NONE)] },
  ];
  assert.deepEqual(splitResults(native), native, 'nothing moves when results already sit in user entries');
  assert.deepEqual(splitResults(splitResults(native)), splitResults(native), 'and a second pass is a no-op');
});
