import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { epochOf } from '../../../src/engine/rows.ts';
import { rest } from '../../support/engine-start.ts';
import { type MandateLab, hold, mandateLab, reserve, usage } from '../../support/mandate-lab.ts';
import { race, reasonOf, settled } from '../../support/race.ts';
import { NO_LABELS } from '../../support/temp-store.ts';

type Lab = MandateLab & { id: string; w: Awaited<ReturnType<MandateLab['bound']>> };
async function started(t: TestContext): Promise<Lab> {
  const lab = await mandateLab(t);
  const id = await lab.made({ add: [lab.thread('th-1'), lab.thread('th-2')] });
  return Object.assign(Object.create(lab) as MandateLab, { id, w: await lab.bound(id) });
}

test('mandate.stop: nothing goes out after it, whatever it meets', async (t) => {
  await t.test('what waits, approved by a term, by the owner, or asked for', async (t) => {
    const lab = await started(t);
    const { p, id, w } = lab;
    const by = async (name: string) => (await p.propose(w.ctx, lab.replyIn(name))).action?.id ?? '';
    const [term, asked, signed] = [await by('th-1'), await by('th-8'), await by('th-9')];
    p.decide(signed, 'once');
    assert.deepEqual(
      [term, asked, signed].map((x) => p.action(x).state),
      ['approved', 'proposed', 'approved'],
    );
    const held = hold(w.ctx, 1000);
    const answer = await lab.stop(id);
    assert.deepEqual([answer.state, answer.revision], ['stopped', 2]);
    for (const x of [term, asked, signed])
      assert.deepEqual([p.action(x).state, p.action(x).stateReason], ['superseded', 'mandate_stopped']);
    for (const x of [term, asked, signed])
      assert.notEqual(reasonOf(await settled(() => p.send(w.ctx, x))), null);
    assert.equal(p.cards('approval').filter((c) => c.state === 'open').length, 0);
    assert.ok(lab.view(id).terms.length === 0, 'its terms are revoked');
    await rest();
    assert.ok(w.ctx.signal.aborted, 'the run is told');
    assert.equal(p.run(w.run.id).state === 'running' && !w.ctx.signal.aborted, false);
    assert.throws(() => {
      const more = reserve(w.ctx, 1);
      if (!more.ok) throw new Error(more.limit);
    });
    // What had gone out before is still counted, once.
    w.ctx.budget.settle(held, usage(700));
    assert.equal(lab.view(id).left.heldMicro, 0);
    assert.deepEqual(p.service.done, []);
    assert.deepEqual(await lab.stop(id), answer, 'a second tap changes nothing');
  });

  await t.test('on either side of a dispatch', async (t) => {
    for (const point of ['before_dispatch_commit', 'after_dispatch_commit']) {
      const lab = await started(t);
      const { p, id, w } = lab;
      const { action } = await p.propose(w.ctx, lab.replyIn('th-1'));
      const [, stopped] = await race(
        point,
        () => p.send(w.ctx, action?.id ?? ''),
        () => lab.stop(id),
      );
      assert.equal(stopped?.status, 'fulfilled', point);
      await rest();
      const { state } = p.action(action?.id ?? '');
      const sent = p.service.done.length;
      // Whoever came first, one outcome is written, and it is the true one.
      if (point === 'before_dispatch_commit') assert.deepEqual([state, sent], ['superseded', 0]);
      else assert.equal(state, sent === 1 ? 'confirmed' : 'failed', `${sent}`);
      const again = await settled(() => p.judge(w.ctx, lab.replyIn('th-1', 'Later')));
      if (again.status === 'fulfilled') assert.notEqual((again.value as { answer: string }).answer, 'allow');
    }
  });

  await t.test('after a restart, and for a run that has not begun', async (t) => {
    const lab = await started(t);
    const { p, id, w } = lab;
    const { action } = await p.propose(w.ctx, lab.replyIn('th-1'));
    const later = p.say(p.thread(), 'Later');
    void later;
    await lab.stop(id);
    await p.crash();
    await rest();
    assert.equal(p.action(action?.id ?? '').state, 'superseded');
    assert.deepEqual([lab.view(id).state, p.service.done.length], ['stopped', 0]);
    assert.ok(!['running', 'queued'].includes(p.run(w.run.id).state), p.run(w.run.id).state);
    assert.equal(lab.m.inForce(id), false);
  });

  await t.test('those that hang on it run in the same transaction', async (t) => {
    const told: string[] = [];
    const lab = await mandateLab(t, {
      wire: (h) => h.extend('mandates', (m) => m.onStop((_, id) => void told.push(id))),
    });
    const [one, two] = [await lab.made({ purpose: 'One.' }), await lab.made({ purpose: 'Two.' })];
    await lab.stop(one);
    assert.deepEqual(told, [one]);
    lab.p.tx((t) => lab.p.port('grants').endBot(t, 'primary'));
    assert.deepEqual(told, [one, two], 'with the bot its work ends');
    assert.deepEqual([lab.view(two).state, lab.view(two).why], ['stopped', 'bot_removed']);
  });
});

test('mandate.stop: a stop in the undo time', async (t) => {
  const lab = await started(t);
  const { p, id, w } = lab;
  const call = { ...lab.replyIn('th-9'), tool: 'fixture_card_send' };
  const { id: sent } = await w.ctx.effects.propose({
    ...{ runId: w.run.id, stepId: 'stp_1', tool: call.tool, operation: call.operation, machine: 'host' },
    ...{ target: call.target, payload: call.payload, facts: { subject: call.subject, risks: [] } },
    ...{ labels: NO_LABELS, decision: await p.judge(w.ctx, call), binding: 1, intentId: 'i1' },
    ...{ expiresAt: p.clock.now() + 3_600_000, epoch: p.read(epochOf) },
  });
  p.tx((t) => p.port('policy').offer(t, sent));
  p.decide(sent, 'once');
  assert.notEqual(p.action(sent).undoUntil, undefined);
  await p.clock.advance(5_000);
  await lab.stop(id);
  await p.clock.advance(60_000);
  await rest();
  assert.deepEqual([p.action(sent).state, p.service.done.length], ['superseded', 0]);
});
