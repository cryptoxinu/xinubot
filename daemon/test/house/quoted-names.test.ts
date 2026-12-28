import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { sentence } from '../../src/house/sentence.ts';

const file = new URL('../../../proto/fixtures/house-names.json', import.meta.url);
const names = JSON.parse(readFileSync(file, 'utf8')) as { name: string; called: string }[];

test('house.names: only a device speaks between our quotation marks, also while a request is on its way', () => {
  assert.ok(names.length > 0);
  for (const { name, called } of names)
    for (const nameBy of ['device', 'owner'] as const) {
      const what = nameBy === 'device' ? called : name;
      const part: Parameters<typeof sentence>[0][number] = {
        name,
        nameBy,
        kind: 'garage',
        abilities: ['cover'],
        reach: 'ok',
        state: [{ ability: 'cover', value: { position: 100 }, at: 0, source: 'told' }],
      };
      assert.equal(sentence([part]), `${what} is open.`);
      assert.equal(sentence([{ ...part, reach: 'no_answer' }]), `${what} does not answer.`);
      const asked = { ability: 'cover', value: 0 } as const;
      assert.equal(sentence([{ ...part, asked }]), `Closing ${what} ...`);
    }
});
