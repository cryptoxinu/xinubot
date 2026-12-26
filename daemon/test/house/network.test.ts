import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runningHouse } from './support/program.ts';

/** Longer than the library waits before it gives up the one address and takes the next. */
const SOON_MS = 8_000;

test('house.network: a device that gives a link-local address alone is reached through the interface of the home', async (t) => {
  const r = await runningHouse(t, {
    plays: { home: () => ({ prefixes: [], interface: 'en7' }), behind: new Map([['fe80::5%en7', '::1']]) },
  });
  const lamp = await r.house.lamp('Lamp', { at: 'fe80::5' });
  const began = performance.now();
  const { devices } = await r.ask('pair', { proof: { code: lamp.code } });
  const tookMs = Math.round(performance.now() - began);
  t.diagnostic(`${tookMs} ms`);
  assert.equal(lamp.controllers, 1);
  assert.equal(devices.length, 1);
  assert.ok(tookMs < SOON_MS, `${tookMs} ms`);
  // Nothing was tried under a name that the system does not know.
  assert.ok(!r.log.said.some((l) => l.includes('house.dial_refused')));
});

test('house.network: a home where IPv6 is turned off adds a device all the same', async (t) => {
  const r = await runningHouse(t, { dialer: (d) => ({ ...d, own: () => ['127.0.0.1'] }) });
  const lamp = await r.house.lamp('Lamp');
  assert.equal((await r.ask('pair', { proof: { code: lamp.code } })).devices.length, 1);
  assert.equal(lamp.controllers, 1);
});
