import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { Shelf, UpdateMac } from '../support/update-lab.ts';

/** What lies in the data folder, by name and content, without what a start writes for itself. */
function dataOf(mac: UpdateMac): Record<string, string> {
  const names = readdirSync(mac.root).filter((n) => n.startsWith('xinu.db'));
  return Object.fromEntries(names.map((n) => [n, readFileSync(join(mac.root, n)).toString('base64')]));
}
async function paired(t: TestContext): Promise<UpdateMac> {
  const mac = new UpdateMac(t, await Shelf.open(t));
  await mac.up();
  await mac.pair();
  // The list of who may come in is of the last good start.
  await mac.down();
  await mac.up();
  await mac.known();
  await mac.down();
  return mac;
}
const reasonOf = async (mac: UpdateMac, method: 'GET' | 'POST', path: string): Promise<unknown> => {
  const a = await mac.phone.raw(method, path, method === 'POST' ? { clientOpId: 'x' } : null);
  return (a.body['details'] as { reason?: string } | undefined)?.reason;
};
/** Its row for Xinu Host. */
const row = async (mac: UpdateMac): Promise<string | undefined> => {
  const { components } = await mac.daemon.helper.call('daemon.status', {});
  return components?.find((c) => c.component === 'update')?.state;
};

test('R-542: with a database that nobody can read it still answers the owner, says why, and touches nothing', async (t) => {
  const mac = await paired(t);
  for (const name of Object.keys(dataOf(mac))) rmSync(join(mac.root, name));
  writeFileSync(join(mac.root, 'xinu.db'), 'this is no database '.repeat(1000));
  const before = dataOf(mac);
  await assert.rejects(mac.up(), /did not come up/);

  await mac.inRescue();
  const s = await mac.status();
  assert.deepEqual([s.state?.state, s.state?.reason, s.current.version], ['rescue', 'falls', '1.0.0']);
  assert.equal(await row(mac), 'rescue');
  // Nothing else is done, and each says where to look.
  for (const [method, path] of [
    ...([
      ['GET', '/snapshot'],
      ['GET', '/devices'],
      ['POST', '/pause'],
      ['POST', '/threads'],
    ] as const),
  ])
    assert.equal(await reasonOf(mac, method, path), 'update_waits', path);
  await assert.rejects(
    mac.phone.change('POST', '/resume', {
      authority: mac.phone.own({ kind: 'resume' }) as unknown as JsonObject,
    }),
  );
  await mac.down();
  assert.deepEqual(dataOf(mac), before);
});

test('R-542: it says that the copy is missing, or that the data is not back yet', async (t) => {
  const mac = await paired(t);
  const db = new DatabaseSync(join(mac.root, 'xinu.db'));
  db.exec("INSERT INTO meta (key, value, created_at) VALUES ('migration:9000', 'planted', 1)");
  db.close();
  await mac.inRescue();
  assert.equal((await mac.status()).state?.reason, 'no_copy');
  await mac.down();

  writeFileSync(
    join(mac.root, 'update', 'back.json'),
    JSON.stringify({
      ...{ v: 1, step: 'agreed', from: '1.1.0', to: '1.0.0', startedAt: 1, minEpoch: 2 },
      ...{ swaps: true, dataFrom: 1 },
    }),
  );
  await mac.inRescue();
  assert.equal((await mac.status()).state?.reason, 'not_restored');
  await mac.down();
});

test('R-542: a device that was removed does not come in through an older list', async (t) => {
  const mac = await paired(t);
  const door = join(mac.root, 'run', 'door.json');
  const old = join(mac.root, 'run', 'old-door');
  copyFileSync(door, old);
  assert.doesNotMatch(readFileSync(door, 'utf8'), /private|secret/i);
  await mac.up();
  await mac.daemon.helper.call('daemon.device_revoke', { deviceId: mac.phone.id });
  await mac.down();
  // The database is gone, and only the list from before the removal is left. The ledger knows better.
  for (const name of Object.keys(dataOf(mac))) rmSync(join(mac.root, name));
  copyFileSync(old, door);
  await mac.inRescue();
  await assert.rejects(mac.status());
  await mac.down();
});

test('R-542: the next good start leaves nothing of it behind', async (t) => {
  const mac = await paired(t);
  const small = join(mac.root, 'update', 'rescue');
  await mac.inRescue();
  assert.ok(existsSync(small));
  assert.equal(existsSync(join(mac.root, 'run', 'spare')), false, 'its room is given up');
  await mac.down();
  await mac.up();
  assert.equal((await mac.status()).state, undefined);
  await mac.phone.snapshot();
  await mac.down();
  assert.equal(existsSync(small), false);
  assert.ok(existsSync(join(mac.root, 'run', 'spare')));
});
