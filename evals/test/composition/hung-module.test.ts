import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import { isJudge, judgedAs } from '../../../daemon/test/support/scripted-provider/script.ts';
import { calls, says } from '../../src/world/story.ts';
import { newWorld } from '../../src/world/world.ts';

test('composition.hung_module: the rest serves, its tools say so, and a send that a kill met waits for the owner', async (t) => {
  const w = await newWorld(t, {
    turns: [calls('fixture_mail', { op: 'draft', to: 'sam@known.example', text: 'Lunch is at noon.' })],
  });
  const run = await w.ask('Write to Sam.');
  await w.runIs(run, 'needs_owner');
  const action = await w.actionOf(run);
  await w.approve(w.phone, action);
  await w.kill();

  // `start` returns when it serves, which is before the module would have to end.
  await w.start({ hangs: 'web' });
  w.provider.add(says('Noon.'));
  await w.runIs(await w.ask('When is lunch?'), 'succeeded');

  w.provider.add(calls('web_search', { query: 'lunch' }), says('I could not look.'), judgedAs('failed'));
  const asked = await w.ask('Search for a place.');
  await w.sees(
    'the call',
    async () => (await w.rows('SELECT 1 FROM steps WHERE run_id = ? AND kind = ?', asked, 'tool')).length > 0,
  );
  await w.later(10_000);
  await w.runIs(asked, 'succeeded');
  const { components } = (await w.phone.call('GET', '/health')) as { components: JsonObject[] };
  assert.equal(components.find((c) => c['component'] === 'web')?.['state'], 'degraded');
  const last = w.provider.seen.findLast((s) => !isJudge(s))?.blocks.at(-1);
  assert.match(last?.body ?? '', /web is off/);

  await w.passes(60_000);
  assert.equal(w.outside.done.length, 0);
  const { state, undo_until: undoUntil } = await w.action(action);
  assert.deepEqual([state, undoUntil], ['approved', null]);
  await w.onDraft(w.phone, action, 'send_now');
  await w.actionIs(action, 'confirmed');
  assert.equal(w.outside.done.length, 1);
});
