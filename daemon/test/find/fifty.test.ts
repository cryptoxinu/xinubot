import assert from 'node:assert/strict';
import { test } from 'node:test';
import { invented } from '../fixtures/find/records.ts';
import { finderOf, placesOf } from '../support/find-lab.ts';

test('find.fifty: of fifty vague requests over 5,000 files in six places, the right file is among the first three', async (t) => {
  const { files, requests } = invented();
  assert.deepEqual([files.length, requests.length], [5000, 50]);
  const { find } = finderOf(placesOf(files));
  const missed: string[] = [];
  const wrongAlone: string[] = [];
  let first = 0;
  for (const { said, query, want } of requests) {
    const { groups, isClear } = await find(query);
    // One that stands under a newer version is not the one that is shown.
    const at = groups.findIndex((g) => g.hit.ref === want);
    if (at === 0) first += 1;
    const shown = groups.slice(0, 3).map((g) => `${g.hit.name} (${g.score.toFixed(1)})`);
    if (at < 0 || at > 2) missed.push(`${said}: ${shown.join(', ') || 'nothing'}`);
    if (isClear && at !== 0) wrongAlone.push(`${said}: ${shown[0]}`);
  }
  t.diagnostic(`first: ${first}, among three: ${50 - missed.length}; missed: ${missed.join(' | ')}`);
  assert.deepEqual(wrongAlone, []);
  assert.ok(50 - missed.length >= 45, missed.join('\n'));
});
