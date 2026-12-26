import assert from 'node:assert/strict';
import { test } from 'node:test';
import { askSet, loadOfSet, planOfSet, setPassed, setTable } from '../../live/skills/set.ts';
import { load, scriptedLab, talk } from './scripted-model.ts';

const SET = {
  everyday: ['good morning'],
  skills: [
    {
      ...{ name: 'green-friends', line: 'Looks after the balcony.', when: 'the balcony needs care' },
      ...{ notFor: ['buying flowers'], means: ['my ficus is brown', 'it droops'], near: ['a green car'] },
    },
  ],
  shipped: { 'skill-authoring': ['do it like this from now on'], 'learn-loop': ['judge the past weeks'] },
};

test('skills.live_set: a kept set is asked part by part with the index that ships, and what it takes is known before', async (t) => {
  const plan = await planOfSet(SET);
  assert.deepEqual(
    plan.parts.map((p) => p.said.length),
    [1, 2, 1, 1],
  );
  assert.equal(plan.left, 1, 'a skill that is off cannot be found');
  const { requests, cachedRead, cacheWrite, index } = await loadOfSet(plan);
  assert.deepEqual([requests, cachedRead], [5, 4 * cacheWrite]);
  assert.ok(index > 0 && index <= 1_500);

  const right = [talk, load('green-friends'), load('green-friends'), talk, load('skill-authoring')];
  const good = await scriptedLab(t, { turns: right });
  const report = await askSet(good.lab, good.main, plan, new Map([['it droops', []]]));
  assert.equal(setPassed(report), true, setTable([report]));
  assert.ok(good.calls().every((c) => c.body.includes('green-friends: Looks after the balcony.')));
  const table = setTable([report]);
  assert.ok(!table.includes('ficus') && !table.includes('droops'), 'numbers alone');

  const eager = await scriptedLab(t, { turns: right.map(() => load('green-friends')) });
  assert.equal(setPassed(await askSet(eager.lab, eager.main, plan)), false);
});
