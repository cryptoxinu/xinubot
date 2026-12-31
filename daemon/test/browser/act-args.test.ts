import '../support/not-the-owners.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toolTokens } from '../../src/prompt/estimate.ts';
import { actIn } from '../../src/tools/browser/act-args.ts';
import { browserTool } from '../../src/tools/browser/browser-tool.ts';
import { modelSchema } from '../../src/tools/schema.ts';
import { signInTool } from '../../src/tools/sign-in/sign-in-tool.ts';

/** What the two tools of this lane may take together, on every request of every bot (R-072), with the end of a login. */
const TWO = 410;

test('act.args: an act takes the keys that are named and no other, and a refusal names them', () => {
  assert.deepEqual(actIn({ kind: 'key', key: 'PageDown' }), { kind: 'key', key: 'PageDown' });
  for (const key of ['Meta+V', 'F5', 'enter', '', 7, ['Enter']])
    assert.throws(() => actIn({ kind: 'key', key }), /the key is one of Enter, Tab/, String(key));
  assert.throws(() => actIn({ kind: 'key' }), /needs key/);
  assert.throws(() => actIn({ kind: 'key', key: 'Enter' }), /name the ref/);
  assert.throws(() => actIn({ kind: 'click', ref: 'e1', key: 'Enter' }), /takes no key/);
});

test('prefix.two_tools: the browser and the sign-in keep to their part of what all tools share', () => {
  const two = [browserTool({} as never), signInTool({} as never)].map(modelSchema);
  const tokens = toolTokens(two);
  assert.ok(tokens <= TWO, `${tokens} tokens`);
});
