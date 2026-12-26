import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { withKeys } from '../../live/models/keys.ts';
import { PROVIDERS } from '../../live/models/providers.ts';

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
  assert.throws(() => withKeys({}, () => undefined), /no key of anthropic or openai or google or ambient/);
  // A provider that was asked for by name is not left out in silence, and the keys of the others go too.
  const one = { XINU_LIVE_OPENAI_KEY: 'b' };
  const google = PROVIDERS.filter((p) => p.slug === 'google');
  assert.throws(() => withKeys(one, () => undefined, google), /no key of google/);
  assert.deepEqual(one, {});
});

test('live.keys: no live suite reads the keys in a way of its own, which stops it where one company has none', () => {
  const live = join(import.meta.dirname, '../../live');
  const own = globSync('**/*.ts', { cwd: live }).filter((file) =>
    readFileSync(join(live, file), 'utf8').includes('XINU_LIVE_${'),
  );
  assert.deepEqual(own, [join('models', 'keys.ts')]);
});
