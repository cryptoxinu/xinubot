import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { onActionState } from '../../src/engine/module.ts';
import { type EngineTest, allowed, atWork, engineStart, rest, until } from '../support/engine-start.ts';
import { codeIs } from '../support/temp-store.ts';

/** Every row that a dispatch may change. */
const rows = (x: EngineTest): unknown =>
  x.f.store?.readTx((r) =>
    ['actions', 'reservations', 'usage', 'approvals', 'leases', 'runs'].map((table) =>
      r.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    ),
  );

function failing(t: TestContext, part: string): void {
  process.env['XINU_FAULT_FAIL'] = part;
  t.after(() => delete process.env['XINU_FAULT_FAIL']);
}

test('dispatch.parts_fail_closed', async (t) => {
  for (const part of ['pause', 'lease', 'gate', 'reserve', 'state', 'audit', 'event', 'hook'])
    await t.test(part, async (t) => {
      const x = await engineStart(t);
      x.limit('day', 10);
      x.limit('month', 100);
      x.cost = 1000;
      const w = await atWork(x);
      const a = await allowed(x, w, { operation: 'write', to: '/notes' });
      const before = rows(x);
      const dispatched = x.events('action.state').length;

      failing(t, part);
      await assert.rejects(x.send(w.ctx, a.id));
      delete process.env['XINU_FAULT_FAIL'];

      assert.deepEqual(x.service.done, []);
      assert.deepEqual(rows(x), before);
      assert.equal(x.events('action.state').length, dispatched);
      assert.deepEqual(
        x.audit.entries.filter((e) => e.kind === 'receipt'),
        [],
      );
      const notices = x.cards('notice');
      if (part === 'audit') {
        assert.deepEqual(
          notices.map((c) => c.body['code']),
          ['audit_broken'],
        );
        assert.deepEqual(
          x.events('health.changed').map((h) => [h['component'], h['state']]),
          [['audit', 'critical']],
        );
      } else assert.deepEqual(notices, []);
      // Nothing was used up, so it can still go once the fault is gone.
      assert.equal((await x.send(w.ctx, a.id)).state, 'confirmed');
      assert.equal(x.service.done.length, 1);
      await w.end();
    });

  await t.test('a hook that throws', async (t) => {
    let broken = true;
    const seen: string[] = [];
    const x = await engineStart(t, {
      wire: () =>
        onActionState('fixture', '*', (_, a, from) => {
          if (a.state === 'dispatched' && broken) throw new Error('the draft cannot be closed');
          seen.push(`${from} ${a.state}`);
        }),
    });
    const w = await atWork(x);
    const a = await allowed(x, w);
    const before = rows(x);
    await assert.rejects(x.send(w.ctx, a.id), codeIs('tool_failed'));
    assert.deepEqual([x.service.done, rows(x)], [[], before]);
    broken = false;
    await x.send(w.ctx, a.id);
    assert.deepEqual(seen, [
      'null proposed',
      'proposed approved',
      'approved dispatched',
      'dispatched confirmed',
    ]);
    await w.end();
  });
});

test('dispatch.concurrent', async (t) => {
  const x = await engineStart(t);
  const w = await atWork(x);
  const a = await allowed(x, w);
  const all = await Promise.allSettled(Array.from({ length: 50 }, () => x.send(w.ctx, a.id)));
  assert.equal(x.service.done.length, 1);
  assert.equal(all.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of all) if (r.status === 'rejected') assert.ok(codeIs('conflict')(r.reason), String(r.reason));
  assert.equal(x.state(a.id), 'confirmed');
  await w.end();
});

test('dispatch.late_result', async (t) => {
  const x = await engineStart(t);
  x.limit('day', 10);
  x.limit('month', 100);
  x.cost = 1000;
  x.service.canLook = false;
  const w = await atWork(x);
  const a = await allowed(x, w, { operation: 'write', to: '/notes' });
  const gate = Promise.withResolvers<void>();
  x.service.gate = gate.promise;
  const sent = x.send(w.ctx, a.id);
  await until('the effect is out', () => x.service.done.length === 1);

  // Its time is over, and then the owner says what became of it.
  await x.clock.advance(20_000);
  assert.equal(x.state(a.id), 'unconfirmed');
  const before = rows(x);
  gate.resolve();
  await rest();
  assert.deepEqual(rows(x), before);
  assert.equal(x.service.done.length, 1);
  await x.clock.advance(30_000);
  assert.equal((await sent).state, 'unconfirmed');
  // Its worker does not listen to the signal, and is given two seconds.
  await x.clock.advance(2000);
  assert.equal(x.run(w.run.id).state, 'outcome_unknown');
  assert.equal(x.cards('notice').filter((c) => c.actionId === a.id).length, 1);
});
