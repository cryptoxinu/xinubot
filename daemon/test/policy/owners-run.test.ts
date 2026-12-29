import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { isAlsoAsked, isFromCommandLine, ownersRun } from '../../src/policy/owners-run.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';

/** Work that a time began. Nobody watches it, and the owner has said nothing in it. */
async function onTime(p: PolicyTest) {
  const w = await p.atWork({ source: 'automation', attended: 0 });
  p.tx((t) => t.prepare("UPDATE messages SET source = 'automation' WHERE run_id = ?").run([w.run.id]));
  const reads = (): void => w.ctx.commit((t) => void w.ctx.takeInputs(t));
  return { ...w, id: w.run.id, thread: w.run.threadId, reads };
}
const whose = (p: PolicyTest, id: string) => p.read((r) => ownersRun(r, id));
/** Work that this one passes on now. */
const passedOn = (p: PolicyTest, of: string): string => {
  const id = p.child(of);
  p.tx((t) => t.prepare('UPDATE runs SET created_at = ? WHERE id = ?').run([p.clock.now(), id]));
  return id;
};
const start = async (t: TestContext) => {
  const p = await policyStart(t);
  return { p, w: await onTime(p) };
};

test('policy.owners_run: a message counts from when the work has read it, whoever began it, and nobody watches it for that', async (t) => {
  const { p, w } = await start(t);
  assert.equal(whose(p, w.id), null);
  const at = p.clock.now();
  assert.equal(p.say(w.thread, 'Use this as your picture'), w.id);
  assert.equal(whose(p, w.id), null, 'it waits');
  w.reads();
  const said = whose(p, w.id);
  assert.deepEqual([said?.threadId, said?.deviceId], [w.thread, p.phone.deviceId]);
  assert.ok((said?.at ?? 0) >= at);
  assert.equal(p.run(w.id).attended, false);
});

test('policy.owners_run: what is passed on rests on what the owner had said by then', async (t) => {
  const { p, w } = await start(t);
  const before = passedOn(p, w.id);
  await p.clock.advance(1000);
  p.say(w.thread, 'Now wear this');
  w.reads();
  await p.clock.advance(1000);
  const after = passedOn(p, w.id);
  assert.equal(whose(p, before), null, 'it was at work before they said it');
  assert.equal(whose(p, after)?.at, whose(p, w.id)?.at);
  assert.equal(whose(p, passedOn(p, after))?.deviceId, p.phone.deviceId, 'also two steps below');
  await p.clock.advance(1000);
  p.say(w.thread, 'And another thing');
  w.reads();
  assert.ok((whose(p, w.id)?.at ?? 0) > (whose(p, after)?.at ?? 0));
});

test('policy.owners_run: only a device in the hand of the owner speaks for them', async (t) => {
  const { p, w } = await start(t);
  const cli = p.device('a command line', { kind: 'cli' });
  p.say(w.thread, 'Take your picture away', cli);
  w.reads();
  assert.deepEqual([whose(p, w.id), p.read((r) => isFromCommandLine(r, w.id))], [null, true]);
  const other = p.device('another phone', { kind: 'phone' });
  p.say(w.thread, 'Take it away', other);
  w.reads();
  assert.equal(whose(p, w.id)?.deviceId, other.deviceId);
  for (const change of ['is_owners = 0', 'is_owners = 1, disowned_at = 1']) {
    p.tx((t) => t.prepare(`UPDATE devices SET ${change} WHERE id = ?`).run([other.deviceId]));
    assert.equal(whose(p, w.id), null, change);
  }
});

test('policy.owners_run: beside its own tools an automation does of the bots only the few things that ask or have Undo', async (t) => {
  const { p, w } = await start(t);
  const may = (operation: string, tool = 'bot_admin'): boolean =>
    p.read((r) => isAlsoAsked(r, w.id, tool, operation));
  assert.equal(may('set_picture'), false);
  p.say(w.thread, 'Use this as your picture');
  w.reads();
  assert.deepEqual(
    ['read', 'propose_edit', 'set_picture'].map((x) => may(x)),
    [true, true, true],
  );
  assert.deepEqual([may('create'), may('export'), may('send', 'mail')], [false, false, false]);
});
