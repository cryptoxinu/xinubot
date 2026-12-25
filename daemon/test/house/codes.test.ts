import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MatterDevice } from '../../../fakes/house/index.ts';
import { runningHouse } from './support/program.ts';

const fault = (why: string) => (e: unknown) => (e as { why?: string }).why === why;
/** Where the four bits that eleven digits hold of a device's number stand in it. */
const short = (d: MatterDevice): number => d.node.state.commissioning.discriminator >> 8;

test('house.codes: eleven digits ask only the device that they name, and no other that waits to be added', async (t) => {
  const r = await runningHouse(t);
  const lamps = [];
  for (let i = 1; i <= 6; i++) lamps.push(await r.house.lamp(`Lamp ${i}`));
  // The one that has waited longest, for the newest is found first.
  const first = lamps.shift();
  assert.ok(first !== undefined);
  const began = performance.now();
  await r.ask('pair', { proof: { code: first.code } });
  t.diagnostic(`${Math.round(performance.now() - began)} ms`);
  assert.equal(first.controllers, 1);
  // Each that is asked with the code of another counts a failed try, and shuts itself after twenty of them.
  assert.deepEqual(
    lamps.map((l) => l.manners.received),
    [0, 0, 0, 0, 0],
  );
});

test('house.codes: the sixteen devices that eleven digits can tell apart are told apart, and a seventeenth has a square only', async (t) => {
  const r = await runningHouse(t);
  const all = await Promise.all(Array.from({ length: 17 }, (_, i) => r.house.device(`Device ${i}`)));
  const extra = all.pop();
  assert.equal(new Set(all.map(short)).size, 16);
  assert.equal(new Set(all.map((d) => d.code)).size, 16);
  assert.throws(() => extra?.code, /square/);
  assert.match(extra?.square ?? '', /^MT:/);
});

test('house.codes: a search that ran out of time is a time-out, and only a device that says no makes a code wrong', async (t) => {
  const r = await runningHouse(t);
  const [lamp, other, slow] = [
    await r.house.lamp('Lamp'),
    await r.house.lamp('Other'),
    await r.house.lamp('Slow lamp'),
  ];
  slow.manners.isOff = true;
  const says = (code: string, why: string) =>
    assert.rejects(r.ask('pair', { proof: { code } }), fault(why), why);
  await Promise.all([
    says('123', 'wrong_code'),
    // The number of the one with the secret of the other: the lamp itself says that this is not its code.
    says(lamp.codeWith(other), 'wrong_code'),
    says(slow.code, 'no_answer'),
  ]);
  assert.deepEqual([lamp.controllers, other.controllers, slow.controllers], [0, 0, 0]);
});
