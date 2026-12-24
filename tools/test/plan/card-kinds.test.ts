import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const packages = new URL('../../../apps/shared/Packages/', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, packages), 'utf8');

test('card_kinds: the apps have a word and a creator for every kind of card', () => {
  // Swift refuses a `switch` without one of them, but only a Mac compiles it, long after a lane is merged.
  const known = /static let known: \[Self\] = \[([^\]]+)\]/.exec(
    read('XinuProtocol/Sources/XinuProtocol/Cards.swift'),
  )?.[1];
  const kinds = known?.match(/\.\w+/g) ?? [];
  assert.ok(kinds.length > 10, 'the generated list of kinds was not found');
  for (const file of ['Words', 'Catalog']) {
    const cases = read(`XinuCards/Sources/XinuCards/${file}.swift`)
      .split('\n')
      .filter((line) => line.trimStart().startsWith('case '))
      .join('\n');
    const missing = kinds.filter((kind) => !new RegExp(`\\${kind}\\b`).test(cases));
    assert.deepEqual(missing, [], `${file}.swift names no such kind`);
  }
});
