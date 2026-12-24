import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { Shelf, UpdateMac } from '../support/update-lab.ts';
import { tempRoot } from '../support/temp-store.ts';

const PAUSED = "SELECT value FROM meta WHERE key = 'paused'";

test('update.back_auto, journey.OJ17: a build that does not start is left for the one before, with nobody at the Mac', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await mac.up();
  await mac.pair();
  const main = join(dirname(tempRoot(t)), 'broken.mjs');
  writeFileSync(main, 'process.exit(1);\n');
  mac.builds.set('1.1.0', { version: '1.1.0', main });
  const { entry } = shelf.put('1.1.0');
  await mac.offered('1.1.0');
  await mac.sign(entry);
  await mac.hostGoesOn();
  const s = await mac.rests('went_back');
  assert.equal(s.current.version, '1.0.0');
  assert.deepEqual([s.state?.version, s.state?.reason], ['1.1.0', 'not_good']);
  assert.equal(s.previous, undefined);
  await mac.down();
  assert.deepEqual(mac.rows(PAUSED), ['0']);
  assert.deepEqual(mac.left(), []);
});

test('update.back_auto, journey.OJ17: a build that serves but has a part that is off is left too', async (t) => {
  const shelf = await Shelf.open(t);
  const mac = new UpdateMac(t, shelf);
  await mac.up();
  await mac.pair();
  mac.builds.set('1.1.0', { version: '1.1.0', args: ['--sick'] });
  const { entry } = shelf.put('1.1.0');
  await mac.offered('1.1.0');
  await mac.sign(entry);
  await mac.hostGoesOn();
  const s = await mac.rests('went_back');
  assert.equal(s.current.version, '1.0.0');
  await mac.down();
  assert.deepEqual(mac.rows(PAUSED), ['0']);
});
