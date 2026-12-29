import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { isAlsoAsked, isFromCommandLine, ownersRun } from '../../src/policy/owners-run.ts';
import { type PolicyTest, policyStart } from '../support/policy-start.ts';

const whose = (p: PolicyTest, id: string) => p.read((r) => ownersRun(r, id));
/** Work that this one passes on now. */
const passedOn = (p: PolicyTest, of: string): string => {
  const id = p.child(of);
  const { threadId } = p.run(id);
  p.tx((t) => t.append({ type: 'run.state', threadId, payload: { runId: id, state: 'queued' } }));
  return id;
};
const start = async (t: TestContext) => {
  const p = await policyStart(t);
  const { ctx, run } = await p.onTime();
  const reads = (): void => ctx.commit((x) => void ctx.takeInputs(x));
  return { p, w: { id: run.id, thread: run.threadId, reads } };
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

test('policy.owners_run: what is passed on rests on what the owner had said by then, whatever the clock says', async (t) => {
  const { p, w } = await start(t);
  const before = passedOn(p, w.id);
  p.clock.set(-60_000);
  p.say(w.thread, 'Now wear this');
  w.reads();
  p.clock.set(-60_000);
  const after = passedOn(p, w.id);
  assert.equal(whose(p, before), null, 'it was at work before they said it');
  assert.equal(whose(p, after)?.at, whose(p, w.id)?.at);
  assert.equal(whose(p, passedOn(p, after))?.deviceId, p.phone.deviceId, 'also two steps below');
  assert.equal(whose(p, passedOn(p, before)), null, 'nor does what that work passes on later');
  p.clock.set(-60_000);
  p.say(w.thread, 'And another thing');
  w.reads();
  const [newest, then] = [whose(p, w.id)?.at ?? 0, whose(p, after)?.at ?? 0];
  assert.ok(newest > 0 && newest < then, 'the newest is the one that came last');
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
  // One that another device let in and nobody has called theirs, then one that was called not theirs.
  for (const [by, no] of [
    [p.phone.deviceId, null],
    [null, 1],
  ] as const) {
    p.tx((t) =>
      t
        .prepare('UPDATE devices SET let_in_by = ?, disowned_at = ? WHERE id = ?')
        .run([by, no, other.deviceId]),
    );
    assert.equal(whose(p, w.id), null, String(no));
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
