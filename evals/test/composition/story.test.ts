import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NOTE, posting } from '../../src/world/story.ts';
import { newWorld } from '../../src/world/world.ts';

test('composition.story: a run asks, the owner signs, it goes out once, and every state has its row', async (t) => {
  const w = await newWorld(t, { turns: posting() });
  const run = await w.ask('Tell them when lunch is.');
  await w.runIs(run, 'needs_owner');
  assert.equal(w.outside.done.length, 0);
  const action = await w.actionOf(run);
  await w.approve(w.phone, action);
  await w.runIs(run, 'succeeded');
  w.provider.check();

  assert.deepEqual(w.outside.texts(), [NOTE]);
  assert.equal((await w.action(action))['state'], 'confirmed');
  const used = await w.rows('SELECT consumed_at FROM approvals');
  assert.equal(used.length, 1);
  assert.notEqual(used[0]?.['consumed_at'], null);
  const audited = await w.rows(
    "SELECT kind FROM audit_log WHERE json_extract(body, '$.actionId') = ? ORDER BY n",
    action,
  );
  assert.deepEqual(
    audited.map((r) => r['kind']),
    ['decision', 'approval', 'dispatch', 'receipt'],
  );
  assert.deepEqual(await w.faults(), []);
  const { stored, stated } = await w.counted();
  assert.deepEqual(stored, stated, 'cost.agrees');
});
