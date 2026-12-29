import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { isAlsoAsked, isFromCommandLine, ownersRun } from '../../src/policy/owners-run.ts';
import { LOCK } from '../../src/unlock/open.ts';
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

test('policy.owners_run: a message that waits when work is passed on is no part of that work, also once it is read', async (t) => {
  const { p } = await start(t);
  const w = await p.atWork({ proof: 'session:ses_of_the_phone' });
  const takeInputs = () => w.ctx.commit((x) => void w.ctx.takeInputs(x));
  takeInputs();
  const read = whose(p, w.run.id)?.at;
  /** As a bot passes work on: by the engine, that keeps how far the one above had read. */
  const begins = (): string => {
    const stepId = w.ctx.beginStep({ kind: 'tool', tool: 'x', operation: 'y', argsDigest: 'd' }).id;
    const threadId = p.thread();
    return p.tx((x) =>
      p.port('linkedRuns').begin(x, {
        ...{ from: w.run.id, threadId, bot: 'ada', space: 'work', stepId, link: 'spawn' },
        ...{ mode: 'ask', attended: false, budgetMicro: 1 },
      }),
    );
  };
  p.clock.set(1000);
  p.say(w.run.threadId, 'She is an investor');
  const before = begins();
  takeInputs();
  const after = begins();
  const newest = whose(p, w.run.id)?.at;
  assert.ok(read !== undefined && newest !== undefined && newest > read);
  assert.equal(whose(p, before)?.at, read, 'it waited, and the one that was begun knows nothing of it');
  assert.equal(whose(p, after)?.at, newest);
  // One from before that was kept: what had been said by the time it began.
  p.tx((x) => x.prepare('UPDATE runs SET above_read_to = NULL WHERE id = ?').run([before]));
  assert.equal(whose(p, before)?.at, newest);
  const wasOpen = LOCK.open;
  LOCK.open = true;
  t.after(() => {
    LOCK.open = wasOpen;
  });
  assert.equal(whose(p, after)?.at, read, 'only the first message has proof');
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

test('policy.owners_run: beside its own tools an automation does only the few things that read, ask or have Undo', async (t) => {
  const { p, w } = await start(t);
  const may = (operation: string, tool = 'bot_admin'): boolean =>
    p.read((r) => isAlsoAsked(r, w.id, tool, operation));
  const people = ['search', 'get', 'set_audience_proposal', 'same_person'];
  const known = (): boolean[] => people.map((x) => may(x, 'contacts'));
  assert.equal(may('set_picture'), false);
  assert.deepEqual(known(), [false, false, false, false]);
  p.say(w.thread, 'Use this as your picture');
  w.reads();
  assert.deepEqual(
    ['read', 'propose_edit', 'set_picture'].map((x) => may(x)),
    [true, true, true],
  );
  assert.deepEqual(known(), [true, true, true, true], 'who somebody is can be said there too');
  assert.deepEqual([may('create'), may('export'), may('send', 'mail')], [false, false, false]);
});
