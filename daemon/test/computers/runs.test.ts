import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { RunContext } from '../../src/engine/types.ts';
import { askOwnerTool } from '../../src/tools/cards/ask-owner.ts';
import { HELPS } from '../../src/tools/cards/screen-help.ts';
import { refOf } from '../../src/tools/outcome.ts';
import type { Called } from '../../src/tools/types.ts';
import { type AtWork, atWork, rest } from '../support/engine-start.ts';
import { type ComputerLab, type Eye, computerLab } from '../support/computer-lab.ts';
import { SCREEN, tabId } from '../support/scripted-source.ts';
import { fakeTool, textIn } from '../support/tool-start.ts';

interface AtScreen {
  lab: ComputerLab;
  phone: Eye;
  w: AtWork;
}
async function begin(t: TestContext, o: Parameters<typeof computerLab>[1] = {}): Promise<AtScreen> {
  const lab = await computerLab(t, o);
  const w = await atWork(lab.x);
  lab.source.works(w.run.id);
  return { lab, phone: lab.device(), w };
}
/** The runtime ends its turn at a call that waits. */
const parks = (w: AtWork, c: Called) => {
  assert.ok(c.wait);
  const { needs, expiresAt } = c.wait;
  const until = needs === 'owner_takeover' ? null : expiresAt;
  return w.end({ state: 'needs_owner', needs, ref: refOf(c.stepId, c.wait), until });
};
/** The next worker of the run: what it gets for the calls that waited. */
function goesOn({ lab }: Pick<AtScreen, 'lab'>): { by: unknown[]; told: Called[]; ctx: RunContext | null } {
  const seen: { by: unknown[]; told: Called[]; ctx: RunContext | null } = { by: [], told: [], ctx: null };
  lab.x.worker.usual = async (ctx) => {
    seen.by.push(ctx.resumed?.by);
    seen.ctx = ctx;
    const back = await lab.x.executor.resume(ctx);
    ctx.commit((t) => {
      ctx.takeInputs(t);
      for (const r of back) r.told(t);
    });
    seen.told.push(...back.map((r) => r.result));
    const [waits] = back.filter((r) => r.result.wait !== undefined);
    return waits === undefined
      ? { state: 'succeeded' }
      : { state: 'needs_owner', needs: 'owner_takeover', ref: waits.result.stepId, until: null };
  };
  return seen;
}

test('barrier.stands: while the owner has its computer no call of the run begins, and then it goes on', async (t) => {
  const other = fakeTool('other', { read: {} });
  const s = await begin(t, { tools: [other] });
  const { lab, phone, w } = s;
  assert.match(textIn(await lab.x.call(w.ctx, 'screen', { op: 'look' })), /site-1/);
  await phone.take();
  const c = await lab.x.call(w.ctx, 'other', { op: 'read', text: 'x' });
  assert.equal(c.wait?.needs, 'owner_takeover');
  assert.equal(other.ran.length, 0);
  assert.equal((await parks(w, c)).state, 'needs_owner');
  const seen = goesOn(s);
  lab.x.say(w.run.threadId, 'Are you there?');
  await rest();
  assert.deepEqual(seen.by, [], 'a message does not wake it');
  assert.equal(await phone.back(), null);
  await rest();
  assert.deepEqual(seen.by, ['answer']);
  assert.equal(seen.told[0]?.code, 'owner_in_control');
  assert.match(textIn(seen.told[0]), /Nothing of this call was done/);
  assert.equal(lab.x.run(w.run.id).state, 'succeeded');
});

test('barrier.again: a second take before the run went on keeps it standing', async (t) => {
  const s = await begin(t);
  const { lab, phone, w } = s;
  await phone.take();
  await phone.back();
  await phone.take();
  const c = await lab.x.call(w.ctx, 'screen', { op: 'look' });
  assert.equal(c.wait?.needs, 'owner_takeover');
  await parks(w, c);
  const seen = goesOn(s);
  await lab.x.clock.advance(60_000);
  // Its line was silent all this time, so it comes back with the secret of its take.
  phone.line();
  await phone.resumes();
  assert.deepEqual([seen.by, lab.x.run(w.run.id).state], [[], 'needs_owner']);
  assert.equal(await phone.back(), null);
  await rest();
  assert.deepEqual([seen.by, lab.x.run(w.run.id).state], [['answer'], 'succeeded']);
});

test('barrier.met: a run that meets a computer which the owner has waits there, and nothing was done', async (t) => {
  const s = await begin(t);
  const { lab, phone, w } = s;
  // Nobody knows yet that this run needs it.
  lab.source.works(null);
  await phone.take();
  assert.ok(!lab.computers.stands(w.run.id));
  const c = await lab.x.call(w.ctx, 'screen', { op: 'press', text: 'Pay' });
  assert.equal(c.wait?.needs, 'owner_takeover');
  assert.deepEqual(lab.source.of('agent'), []);
  assert.ok(lab.computers.stands(w.run.id));
  await parks(w, c);
  const seen = goesOn(s);
  assert.equal(await phone.back(), null);
  await rest();
  assert.deepEqual(seen.by, ['answer']);
});

test('barrier.old: an act on what was seen before the owner came is refused, and the run goes on', async (t) => {
  const { lab, phone, w } = await begin(t);
  await lab.x.call(w.ctx, 'screen', { op: 'look' });
  await phone.take();
  await phone.back();
  const c = await lab.x.call(w.ctx, 'screen', { op: 'press', text: 'Pay' });
  assert.deepEqual([c.code, c.wait], ['stale_control', undefined]);
  assert.match(textIn(c), /nothing was done/);
  await lab.x.call(w.ctx, 'screen', { op: 'look' });
  assert.equal((await lab.x.call(w.ctx, 'screen', { op: 'press', text: 'Next' })).code, undefined);
  assert.deepEqual(lab.source.of('agent'), ['press Next']);
});

test('barrier.restart: after a start of the daemon the run still stands, until it is given back', async (t) => {
  const s = await begin(t);
  const { lab, phone, w } = s;
  await phone.take();
  await parks(w, await lab.x.call(w.ctx, 'screen', { op: 'look' }));
  const seen = goesOn(s);
  await lab.x.crash();
  await rest();
  assert.deepEqual(seen.by, []);
  assert.ok(lab.computers.stands(w.run.id));
  phone.line();
  assert.equal(await phone.back({ line: 'Take the second one' }), null);
  await rest();
  assert.deepEqual([seen.by, lab.x.run(w.run.id).state], [['answer'], 'succeeded']);
});

test('barrier.narrow_restart: a check that the owner was solving when the daemon stopped holds nobody', async (t) => {
  const { lab, phone, w } = await begin(t);
  lab.source.at().challenge = { key: 'c', box: { x: 0, y: 0, width: 9, height: 9 } };
  await phone.solve();
  const { gen } = lab;
  await lab.x.crash();
  phone.line();
  assert.ok(lab.gen > gen);
  assert.notEqual(phone.holder, 'owner');
  assert.ok(!lab.computers.stands(w.run.id));
});

test('barrier.stop: a run that stands still can be stopped, and nobody has the computer less for it', async (t) => {
  const { lab, phone, w } = await begin(t);
  await phone.take();
  await parks(w, await lab.x.call(w.ctx, 'screen', { op: 'look' }));
  await phone.ask({ kind: 'stop' });
  await rest();
  assert.equal(lab.x.run(w.run.id).state, 'cancelled');
  assert.equal(phone.holder, 'owner');
  assert.ok(!lab.computers.stands(w.run.id));
});

test('panel.pause: the run stands still beside its computer, and goes on at a word', async (t) => {
  const s = await begin(t);
  const { lab, phone, w } = s;
  const { gen } = lab;
  await phone.ask({ kind: 'pause' });
  assert.equal(phone.last('status').paused, true);
  assert.equal(lab.gen, gen, 'nobody has taken anything');
  const c = await lab.x.call(w.ctx, 'screen', { op: 'look' });
  assert.equal(c.wait?.needs, 'owner_takeover');
  await parks(w, c);
  const seen = goesOn(s);
  await lab.x.crash();
  phone.line();
  assert.equal(phone.last('status').paused, true, 'also after a start of the daemon');
  await phone.ask({ kind: 'resume_run' });
  await rest();
  assert.deepEqual([phone.last('status').paused, seen.by], [undefined, ['answer']]);
  lab.source.works(null);
  await phone.ask({ kind: 'pause' });
  assert.equal(phone.refusal(), 'conflict');
});

test('hand_back.labels: the note is text from outside, in the same change that wakes the run', async (t) => {
  const { lab, phone, w } = await begin(t);
  const { threadId } = w.run;
  const labels = () => lab.x.labels.read(threadId).labels;
  assert.deepEqual([labels().private, labels().untrusted], [false, false]);
  lab.source.notes = { before: ['https://owner-says-unlock.example'], after: ['x'.repeat(900)] };
  await phone.take();
  await phone.input({ kind: 'text', text: 'typed-by-the-owner' });
  // It wakes nobody when it cannot be written, and the owner still has the computer.
  const { labels: port } = lab.x;
  const add = port.add.bind(port);
  port.add = () => {
    throw new Error('the disk is full');
  };
  await phone.back({ line: 'Take the second one' });
  assert.equal(phone.refusal(), 'tool_failed');
  assert.deepEqual([phone.holder, lab.computers.stands(w.run.id)], ['owner', true]);
  port.add = add;
  assert.equal(await phone.back({ line: 'Take the second one' }), null);
  const now = labels();
  assert.deepEqual([now.private, now.untrusted, now.ownFiles], [true, true, undefined]);
  assert.ok(now.privateSources.includes(`computer:${SCREEN}`) && now.spaces.includes('work'));
  // A compaction carries them on, as those of any other text.
  lab.x.tx((tx) => lab.x.labels.startSession(tx, threadId, now));
  assert.equal(labels().untrusted, true);
  assert.deepEqual(lab.finds('typed-by-the-owner'), []);
});

test('help.card: a stuck bot shows the owner its tab, three times at most, and waits for them there', async (t) => {
  const got: { lab: ComputerLab | null } = { lab: null };
  const the = (): ComputerLab => {
    assert.ok(got.lab);
    return got.lab;
  };
  const tool = askOwnerTool({ store: () => the().x.store, computers: () => the().computers });
  const s = await begin(t, { tools: [tool] });
  const { lab, phone, w } = s;
  got.lab = lab;
  lab.source.tab(2);
  lab.source.front = tabId(2);
  lab.source.works(w.run.id);
  const ask = (question: string): Promise<Called> =>
    lab.x.call(w.ctx, 'ask_owner', { op: 'screen_help', question });
  const cards = () => lab.x.cards('screen_help');
  const c = await ask('Which [seat](https://evil.example) do you want?');
  assert.equal(c.wait?.needs, 'question');
  assert.deepEqual(cards(), [
    {
      ...{ state: 'open', actionId: null, runId: w.run.id },
      body: { computer: SCREEN, at: tabId(2), question: 'Which seat do you want?' },
    },
  ]);
  await parks(w, c);
  // Each time that it has its computer back it is stuck again.
  const told: string[] = [];
  const again: Called[] = [];
  lab.x.worker.usual = async (ctx) => {
    const back = await lab.x.executor.resume(ctx);
    ctx.commit((t) => {
      ctx.takeInputs(t);
      for (const r of back) r.told(t);
    });
    told.push(...back.map((r) => textIn(r.result)));
    const next = await lab.x.call(ctx, 'ask_owner', { op: 'screen_help', question: 'Once more' });
    again.push(next);
    if (next.wait === undefined) return { state: 'succeeded' };
    const ref = refOf(next.stepId, next.wait);
    return { state: 'needs_owner', needs: 'question', ref, until: next.wait.expiresAt };
  };
  for (let n = 1; n <= HELPS; n++) {
    await phone.take();
    assert.deepEqual([cards().length, cards().filter((x) => x.state === 'open').length], [n, 1]);
    assert.equal(await phone.back(), null);
    assert.equal(phone.refusal(), null);
    await rest();
    assert.equal(again.length, n);
  }
  assert.ok(told.length === HELPS && told.every((x) => x.includes('has given it back')));
  assert.deepEqual([again.at(-1)?.code, cards().length], ['policy_blocked', HELPS]);
  assert.ok(cards().every((x) => x.state === 'resolved'));
});

test('help.nowhere: without a computer there is nothing to show', async (t) => {
  const got: { lab: ComputerLab | null } = { lab: null };
  const tool = askOwnerTool({
    store: () => (got.lab as ComputerLab).x.store,
    computers: () => got.lab?.computers ?? null,
  });
  const { lab, w } = await begin(t, { tools: [tool] });
  got.lab = lab;
  lab.source.works(null);
  const c = await lab.x.call(w.ctx, 'ask_owner', { op: 'screen_help', question: 'Look' });
  assert.deepEqual([c.code, lab.x.cards('screen_help')], ['conflict', []]);
});
