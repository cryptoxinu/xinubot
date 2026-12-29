import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cutPoint } from '../../src/runtime/compaction.ts';
import { fit } from '../../src/runtime/fit.ts';
import { contextLimits } from '../../src/runtime/limits.ts';
import { type Entry, part, resultPart, textPart, tokensOf, userEntry } from '../../src/runtime/history.ts';
import { NONE } from '../../src/tools/labels.ts';
import { filler } from '../support/loop-lab.ts';

/** The owner's message, all of it pasted: words of the owner's own are never cut. */
const user = (text: string): Entry =>
  userEntry(textPart('owner', text, NONE, [{ start: 0, end: text.length }]));
const bot = (text: string): Entry => ({ role: 'assistant', parts: [textPart('bot', text, NONE)] });
const call = (id: string): Entry => ({
  ...{ role: 'assistant', parts: [part('bot', { type: 'tool_call', id, name: 'notes', args: {} }, NONE)] },
});
const result = (callId: string, text: string): Entry =>
  userEntry(resultPart(callId, { content: [{ type: 'text', text }], labels: NONE }));

test('limits: the numbers of rules 28 to 30, and smaller ones for a smaller window', () => {
  const big = { contextTokens: 200_000, maxOutputTokens: 64_000 };
  assert.deepEqual(contextLimits(big, 'attended'), {
    ...{ output: 8_000, betweenTurns: 40_000, withinRun: 90_000, request: 192_000 },
    ...{ log: 6_000, owner: 4_000, recent: 8_000 },
  });
  assert.equal(contextLimits(big, 'unattended').output, 2_000);
  assert.equal(contextLimits({ ...big, maxOutputTokens: 1_000 }, 'attended').output, 1_000);
  for (const contextTokens of [16_000, 32_000, 64_000, 100_000, 1_000_000])
    for (const kind of ['attended', 'unattended'] as const) {
      const l = contextLimits({ contextTokens, maxOutputTokens: 64_000 }, kind);
      assert.ok(l.betweenTurns <= contextTokens * 0.7 && l.withinRun <= contextTokens * 0.7);
      assert.ok(l.request + l.output <= contextTokens);
      // What a compaction leaves does not call for the next one.
      assert.ok(7_000 + l.log + l.owner + l.recent < l.betweenTurns, `${contextTokens}`);
    }
});

test('limits: with long texts of the owner before it a compaction keeps less, and still does not call for the next', () => {
  for (const contextTokens of [32_000, 64_000, 200_000]) {
    const model = { contextTokens, maxOutputTokens: 64_000 };
    const usual = contextLimits(model, 'attended');
    assert.deepEqual(contextLimits(model, 'attended', 7_000), usual, 'a short prefix changes nothing');
    const l = contextLimits(model, 'attended', 18_000);
    assert.ok(18_000 + l.log + l.owner + l.recent < l.betweenTurns, `${contextTokens}`);
    assert.equal(l.betweenTurns, usual.betweenTurns);
  }
});

test('limits: the largest texts of new input are cut to what is left, and each names its whole', () => {
  const small = [user('short'), result('c1', 'also short')];
  assert.deepEqual(fit(small, 1_000), { entries: small, wholes: [] });
  const input = [
    user(`${filler(30_000, 'a')}\u{1F600}`),
    result('c1', filler(500, 'b')),
    user(filler(9_000, 'c')),
  ];
  for (const room of [20_000, 5_000, 1_500]) {
    const { entries, wholes } = fit(input, room);
    assert.ok(tokensOf(entries) <= room, `${tokensOf(entries)} of ${room}`);
    assert.equal(entries.length, 3);
    for (const { sha256, bytes } of wholes) {
      assert.ok(JSON.stringify(entries).includes(sha256));
      assert.ok(JSON.stringify(input).includes(JSON.stringify(new TextDecoder().decode(bytes))));
    }
  }
  assert.equal(fit(input, 20_000).wholes.length, 1);
  const picture = { type: 'image', blob: 'f'.repeat(64), mediaType: 'image/png' } as const;
  const look = [picture, picture].map((b) => part('file', b, NONE));
  const { entries } = fit([userEntry(textPart('owner', 'look', NONE), ...look)], 6_000);
  assert.deepEqual(
    entries[0]?.parts.map((p) => p.block.type),
    ['text', 'image', 'text'],
  );
  // Nearly no room at all still gives something that names the whole.
  assert.ok(tokensOf(fit([user(filler(10_000))], 0).entries) < 200);
});

test('limits: the end that stays begins at a run, else between two steps, never between a call and its result', () => {
  const run = (n: number, tokens: number): Entry[] => [
    ...[user(`question ${n}`), call(`c${n}`), result(`c${n}`, filler(tokens)), bot(`answer ${n}`)],
  ];
  const three = [...run(1, 3_000), ...run(2, 3_000), ...run(3, 3_000)];
  assert.equal(cutPoint(three, 8_000), 4);
  assert.equal(cutPoint(three, 100_000), 0);
  // The last run alone is too large: the cut lies inside it.
  const long = [
    ...run(1, 100),
    user('now'),
    call('a'),
    result('a', filler(9_000)),
    call('b'),
    result('b', 'x'),
  ];
  const at = cutPoint(long, 8_000);
  assert.equal(at, 7);
  assert.equal(long[at]?.role, 'assistant');
  // Results that are still to come keep their calls.
  assert.equal(cutPoint([user('q'), call('a')], 0), 1);
  assert.equal(cutPoint([user('q'), call('a'), result('a', filler(20_000))], 10), 1);
  assert.equal(cutPoint([], 10), 0);
});
