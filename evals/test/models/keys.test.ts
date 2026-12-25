import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withKeys } from '../../live/models/keys.ts';

test('live.keys: only providers with a key are asked, the others are named, and no key stays behind', () => {
  const env = {
    XINU_LIVE_OPENAI_KEY: 'b',
    XINU_LIVE_ANTHROPIC_KEY: 'a',
    XINU_LIVE_GOOGLE_KEY: '',
    OTHER: 'x',
  };
  const said: string[] = [];
  const there = withKeys(env, (line) => said.push(line));
  assert.deepEqual(
    there.map(({ spec, key }) => [spec.slug, key]),
    [
      ['anthropic', 'a'],
      ['openai', 'b'],
    ],
  );
  assert.deepEqual(said, ['NOT ASKED, for there is no key: google, ambient']);
  assert.deepEqual(env, { OTHER: 'x' });
  assert.throws(() => withKeys({}, () => undefined), /no key of any provider/);
});
