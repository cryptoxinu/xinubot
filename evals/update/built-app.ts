/**
 * The starts of an update, made by the daemon out of a built Xinu Host on a made-up installation: the trial of the new
 * build, the rescue after its fifth fall, a start as usual after that, and the way back to the build before.
 *
 *   node evals/update/built-app.ts <app>
 *
 * A release holds its start against what Xinu Host gives, and runs under the runtime of the app, so only the app itself
 * shows that the owner is answered when it falls. It has no port, and the phone comes in as over the link.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { Shelf, UpdateMac } from '../../daemon/test/support/update-lab.ts';
import { isMain } from '../../tools/src/lib.ts';

const [OLD, NEW] = ['0.1.0', '0.3.0'];
const THREADS = 'SELECT count(*) FROM threads';

async function starts(t: TestContext, folder: string): Promise<void> {
  const mac = new UpdateMac(t, await Shelf.open(t), { release: true, linked: true });
  const shipped = { main: join(folder, 'xinud.mjs'), program: join(folder, 'xinud') };
  mac.placed = { version: OLD, ...shipped };
  await mac.up();
  await mac.pair();
  await mac.known();
  assert.equal((await mac.status()).current.version, OLD);
  await mac.down();
  console.log('pass  the installed daemon starts from empty data and knows the paired phone');
  // The network and its proof signer are fixtures only in this first process. The trial itself uses the app.
  mac.placed = { version: OLD };
  mac.builds.set(NEW, { version: NEW, ...shipped });
  mac.shelf.put('0.2.0');
  await mac.up();
  const { entry } = mac.shelf.put(NEW);
  await mac.offered(NEW);
  assert.equal(mac.shelf.images(), 0);
  await assert.rejects(mac.sign(entry, { version: '0.2.0' }));
  assert.equal(mac.shelf.images(), 0);
  await mac.sign(entry);
  await mac.takes();
  assert.equal(mac.shelf.images(), 1);
  console.log('pass  one signed update skips the intervening version');

  await mac.up();
  assert.equal((await mac.rests('trial')).current.version, NEW);
  assert.equal(await mac.row(), 'trial');
  await mac.write('during the trial');
  await mac.known();
  console.log('pass  it starts, is on trial, and the phone writes to it');
  await mac.down();

  await mac.inRescue();
  const { state, current } = await mac.status();
  assert.deepEqual([state?.state, state?.reason, current.version], ['rescue', 'falls', NEW]);
  assert.equal(await mac.row(), 'rescue');
  await assert.rejects(mac.phone.snapshot());
  console.log('pass  in a rescue it comes up, tells the phone what is wrong, and does nothing else');
  await mac.down();

  await mac.up();
  assert.equal((await mac.rests('trial')).current.version, NEW);
  console.log('pass  it starts as usual after a rescue');
  await mac.down();

  await mac.returns();
  assert.equal((await mac.rests('went_back')).current.version, OLD);
  await mac.settled();
  await mac.down();
  assert.deepEqual(mac.rows(THREADS), ['2']);
  console.log('pass  the build before is back, with all data');
}

async function main(app: string): Promise<void> {
  const clean: (() => unknown)[] = [];
  const t = { after: (fn: () => unknown) => void clean.push(fn) } as unknown as TestContext;
  try {
    await starts(t, join(app, 'Contents', 'Resources', 'daemon'));
  } finally {
    for (const fn of clean.reverse()) await fn();
  }
}

if (isMain(import.meta.url)) {
  const [app, ...more] = process.argv.slice(2);
  if (app === undefined || more.length > 0) throw new Error('usage: built-app.ts <app>');
  await main(app);
}
