import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { looksInVain, posting, says } from '../../src/world/story.ts';
import { type World, newWorld } from '../../src/world/world.ts';

/** The effect has happened, and the daemon dies before it hears so. */
async function dead(t: TestContext): Promise<{ w: World; run: string; action: string }> {
  const w = await newWorld(t, { turns: [...posting(), says('As I was told.')] });
  const run = await w.ask('Tell them when lunch is.');
  await w.runIs(run, 'needs_owner');
  const action = await w.actionOf(run);
  w.outside.hold();
  await w.approve(w.phone, action);
  await w.outside.arrived(1);
  await w.kill();
  w.outside.release();
  assert.equal((await w.action(action))['state'], 'dispatched');
  return { w, run, action };
}

/** The owner asks afterwards, and this is what the model is told of the post when it answers. */
async function heardLater(w: World, run: string): Promise<string> {
  const question = 'Did that go through?';
  const thread = String((await w.run(run))['thread_id']);
  const next = (await w.phone.send(thread, question))['runId'] as string;
  await w.runIs(next, 'succeeded');
  const asked = w.provider.seen.findLast((s) => JSON.stringify(s.blocks).includes(question));
  const results = asked?.blocks.filter((b) => b.type === 'tool_result') ?? [];
  return results.map((b) => String((JSON.parse(b.body) as { content: unknown }).content)).join('\n');
}

test('composition.lost_ack_known: the look-up finds it, so it is confirmed and the run goes on', async (t) => {
  const { w, run, action } = await dead(t);
  await w.start();
  await w.actionIs(action, 'confirmed');
  await w.runIs(run, 'succeeded');
  assert.match(await heardLater(w, run), /^done\b/);
  w.provider.check();
  assert.equal(w.outside.done.length, 1);
  assert.deepEqual(await w.faults(), []);
});

test('composition.lost_ack_unknown: nobody can say, so the owner is told and it is never sent again', async (t) => {
  const { w, run, action } = await dead(t);
  w.outside.canLook = false;
  await w.start();
  await looksInVain(w, run);
  await w.runIs(run, 'outcome_unknown');
  assert.equal((await w.action(action))['state'], 'unconfirmed');
  const notices = await w.rows("SELECT body FROM cards WHERE kind = 'notice'");
  assert.equal(notices.filter((r) => String(r['body']).includes('outcome_unknown')).length, 1);
  assert.match(
    await heardLater(w, run),
    /^outcome_unknown: nobody knows whether it was done; it is not tried again$/,
  );

  await w.kill();
  await w.start();
  await w.passes(60 * 60_000);
  assert.equal(w.outside.done.length, 1);
  assert.equal((await w.run(run))['state'], 'outcome_unknown');
  assert.deepEqual(await w.faults(), []);
});
