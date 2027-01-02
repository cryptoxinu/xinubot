import assert from 'node:assert/strict';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import type { CallCard } from '@xinu/proto';
import { until, untilTold } from '../support/model-lab.ts';
import { CALLER, desk } from './support/desk.ts';
import type { FakeLine } from './support/fake-line.ts';
import { MINUTES, RATES, dialled, mostOf, office, sameWorld, signs } from './support/office.ts';

const CHILD = join(import.meta.dirname, 'support/child.ts');

/** The daemon dies at this point after a signature, and another one opens the same data. */
async function killedAt(
  t: TestContext,
  point: string,
  o: { line?: Partial<FakeLine>; between?: (line: FakeLine) => void; later?: number } = {},
) {
  const x = await office(t);
  const { d, line } = x;
  const { sheet, id } = await x.sheet();
  Object.assign(line, o.line);
  const env = sameWorld(x);
  const { later = 0 } = o;

  d.phone.drop();
  const first = await d.asProcess({ ...env, XINU_FAULT: `${point}:1` }, CHILD);
  // The process may be gone before its answer has left.
  void x.sign(sheet).catch(() => null);
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' }, first.lines().slice(-8).join('\n'));
  const atDeath = line.dials.length;
  o.between?.(line);

  d.phone.drop();
  d.later(later);
  const passed = String(Number(env['XINU_TEST_PASSED']) + later);
  const second = await d.asProcess({ ...env, XINU_TEST_PASSED: passed }, CHILD);
  /** The card as the phone gets it from this daemon. */
  let card: CallCard | undefined;
  // Somebody may still be on the telephone, so it does not wait for its turn in the first minute.
  const end = performance.now() + 20_000;
  while (card?.step !== 'over') {
    assert.ok(performance.now() < end, `the call is not over: ${JSON.stringify(card)}`);
    const { cards } = await d.phone.snapshot();
    card = (cards as unknown as { id: string; body: CallCard }[]).find((c) => c.id === id)?.body;
    if (card?.step !== 'over') await wait(100);
  }
  // Neither the old signature nor a new one for this sheet sets anything going.
  const path = `/calls/${sheet.actionId}/sign`;
  await assert.rejects(d.phone.change('POST', path, signs(d, sheet)), /conflict|signed or closed/);
  second.child.kill('SIGTERM');
  assert.deepEqual(await second.ended, { code: 0, signal: null }, second.lines().slice(-8).join('\n'));

  const held = d.rows(
    `SELECT r.state, u.cost_micro AS cost FROM reservations r LEFT JOIN usage u ON u.reservation_id = r.id
     WHERE r.step_id GLOB 'call:*'`,
  );
  return {
    ...{ ...x, card, sheet, atDeath },
    /** What this call has cost by the books, once nothing is held for it any more. */
    booked: held.reduce((sum, r) => {
      assert.notEqual(r['state'], 'held', 'a sum is still held');
      return sum + (r['state'] === 'released' ? 0 : Number(r['cost'] ?? 0));
    }, 0),
  };
}

for (const point of ['call_signed', 'call_looked', 'before_call_mark'])
  test(`call.once: at ${point} nothing was dialled, and the next daemon dials nothing either`, async (t) => {
    const x = await killedAt(t, point);
    assert.equal(x.atDeath, 0);
    dialled(x, 0);
    assert.deepEqual([x.card.outcome, x.card.again], ['not_called', true]);
    assert.equal(x.booked, x.card.costMicro);
  });

test('call.once: at after_call_mark the signature is used up, so nobody knows, and nothing is dialled', async (t) => {
  const x = await killedAt(t, 'after_call_mark', { later: 40_000 });
  assert.equal(x.atDeath, 0);
  dialled(x, 0);
  assert.equal(x.card.outcome, 'unknown', 'the service knows of no such call, and that proves nothing');
  assert.equal(x.booked, mostOf());
});

for (const point of ['after_call_dial', 'after_call_id', 'call_connected'])
  test(`call.once: at ${point} the call runs; the next daemon finds it by our own id, ends it and dials nothing`, async (t) => {
    const x = await killedAt(t, point, { line: { way: 'stays' }, between: (line) => line.pass(30) });
    assert.equal(x.atDeath, 1);
    dialled(x, 1);
    assert.deepEqual([x.card.outcome, x.card.seconds], ['cut', 30]);
    assert.ok(x.line.hungUp.length >= 1);
    assert.equal(x.booked, x.card.costMicro);
    assert.equal(x.booked, RATES.lookUp + RATES.minute + 30 * RATES.second);
  });

for (const point of ['before_call_end', 'after_call_end'])
  test(`call.once: at ${point} the call was over, and it is told once`, async (t) => {
    const x = await killedAt(t, point);
    dialled(x, 1);
    assert.deepEqual([x.card.outcome, x.card.seconds], ['done', 42]);
    assert.equal(x.booked, x.card.costMicro);
  });

for (const finds of ['none', 'cannot', 'silent'] as const)
  test(`call.not_known: killed before the id of the service was stored, and the service says "${finds}"`, async (t) => {
    const x = await killedAt(t, 'after_call_dial', {
      line: { finds, way: 'stays' },
      // A "no" is believed after half a minute, and silence only after the longest call.
      later: finds === 'none' ? 40_000 : 9 * 60_000,
    });
    assert.equal(x.atDeath, 1);
    dialled(x, 1);
    assert.equal(x.card.outcome, 'unknown');
    assert.match(x.card.said ?? '', /Nothing is dialled again by itself/);
    assert.equal(x.booked, mostOf());
  });

test('call.cut_off: with the daemon dead the line itself ends the call at its longest time', async (t) => {
  const x = await killedAt(t, 'call_connected', {
    line: { way: 'stays' },
    between(line) {
      line.pass(24 * 60 * 60);
      const [call] = line.calls();
      assert.deepEqual([call?.isOver, call?.seconds], [true, MINUTES * 60], 'nobody here had to end it');
    },
  });
  dialled(x, 1);
  assert.deepEqual([x.card.outcome, x.card.seconds], ['done', MINUTES * 60]);
  assert.ok((x.card.costMicro ?? Infinity) <= x.sheet.mostMicro);
});

test('call.cut_off: a line that keeps no longest time or no highest price gets no sheet', async (t) => {
  const x = await office(t);
  for (const change of [{ keepsTime: false }, { keepsPrice: false }]) {
    x.line.service = { ...x.line.service, keepsTime: true, keepsPrice: true, ...change };
    assert.match(await x.orders(), /cannot end a call by itself/);
  }
  assert.deepEqual([x.cards(), x.line.lookUps], [[], []]);
});

for (const when of ['before_answer', 'before_reply', 'talking', 'expired'] as const)
  test(`answer.kill_${when}: a new process finds the written call and ends it even with answering off`, async (t) => {
    const x = await desk(t);
    const { d, line } = x;
    await x.answers({ appointments: false });
    const env = sameWorld(x);
    d.phone.drop();
    const first = await d.asProcess({ ...env, XINU_TEST_ANSWER: 'yes' }, CHILD);
    const kill = (): void => {
      first.child.kill('SIGKILL');
    };
    if (when === 'before_answer')
      line.before = (q) => {
        if (q !== 'take') return;
        kill();
        throw new Error('no answer sent to the carrier');
      };
    if (when === 'before_reply') line.afterTake = kill;
    const start = line.asked.length;
    const id = line.rings(CALLER);
    const row = () => d.rows('SELECT * FROM call_ins WHERE service_id = ?', id)[0];
    const midCall = when === 'talking' || when === 'expired';
    if (midCall) {
      await until('the greeting', () => line.calls().some((c) => c.said.length > 0));
      // The first voice usage check follows the commit that records the connection.
      await until('the connection', () => line.asked.slice(start).includes('used'));
      kill();
    }
    assert.deepEqual(
      await first.ended,
      { code: null, signal: 'SIGKILL' },
      first.lines().slice(-8).join('\n'),
    );
    const saved = row();
    assert.ok(saved);
    assert.equal(saved['state'], midCall ? 'connected' : 'taken');
    assert.equal(saved['ends_at'], Number(saved['created_at']) + 300_000);
    const n = when === 'before_answer' ? 0 : 1;
    assert.equal(line.takes.length, n);
    const later = when === 'expired' ? 25 * 60 * 60_000 : 0;
    const passed = String(Number(env['XINU_TEST_PASSED']) + later);
    const checked = line.asked.length;
    if (when === 'expired')
      line.before = (q, count) => {
        if (q === 'hangUp' && count <= 2) throw new Error('the service is still offline');
      };
    d.phone.drop();
    d.later(later);
    const second = await d.asProcess({ ...env, XINU_TEST_PASSED: passed }, CHILD);
    await until('the old call is hung up', () => line.hungUp.includes(id));
    await untilTold('the end is recorded', async () => {
      const text = await d.phone.call('GET', `/calls/${String(saved['call_id'])}/text?after=0`);
      return text['isOver'] === true;
    });
    const recovery = line.asked.slice(checked);
    assert.ok(recovery.lastIndexOf('ended') > recovery.lastIndexOf('hangUp'));
    assert.equal(line.takes.length, n);
    second.child.kill('SIGTERM');
    assert.deepEqual(await second.ended, { code: 0, signal: null }, second.lines().slice(-8).join('\n'));
    assert.ok(['done', 'failed', 'unknown'].includes(String(row()?.['state'])));
  });
