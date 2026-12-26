import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Similar } from '../../../daemon/src/skills/similar.ts';
import { byMeaning, byWords, ownParts, partsOf, resultOf } from '../../live/skills/meaning.ts';

/** Knows one wish, and holds everything else for equally far. */
const knows = (wish: string, skill: RegExp): Similar => ({
  near: (said, texts) => Promise.resolve(texts.map((t) => (said === wish && skill.test(t) ? 0.9 : 0.1))),
  know: () => undefined,
});
const SET = {
  everyday: ['good morning'],
  skills: [
    {
      ...{ name: 'green-friends', line: 'Looks after the balcony.', when: 'the balcony needs care' },
      ...{ notFor: ['buying flowers'], means: ['my ficus is brown', 'it droops'], near: ['a green car'] },
    },
  ],
  shipped: {},
};

test('skills.meaning: a kept set is read as skills of the owner, and what is found, wrong and quiet is counted', async () => {
  const parts = await partsOf(SET);
  const part = (name: string) => parts.find((p) => p.name === name) ?? assert.fail(name);
  const finds = byMeaning(knows('my ficus is brown', /balcony\. the balcony/));
  const one = await resultOf(part('means one'), finds);
  assert.deepEqual([one.named, one.first, one.wrong, one.meant], [1, 1, 0, 2]);
  assert.equal((await resultOf(part('means one'), byWords)).named, 0);
  const none = await resultOf(part('only sounds like one'), finds);
  assert.deepEqual([none.quiet, none.none], [1, 1]);
});

test('skills.meaning: each sentence of our own sets that means a skill has it among those that are searched', async () => {
  for (const { name, skills, said } of await ownParts()) {
    assert.ok(said.length > 0, name);
    for (const [say, want] of said)
      assert.ok(want === null || skills.some((s) => s.name === want), `${name}: ${say}`);
  }
});
