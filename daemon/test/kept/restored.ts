import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { parseBundle } from '../../src/backup/recovery-key.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { setsIn } from '../support/backup-lab.ts';
import { until } from '../support/model-lab.ts';
import { newMac, step3 } from '../support/new-mac.ts';
import { rested, resume } from '../support/used-daemon.ts';
import { OFF_MS, type Opened, phoneKeysOf, readBeside, secretsOf } from './beside.ts';
import { NOW, unpacked } from './installation.ts';
import { keyOf } from './keys.ts';
import { ready, signsAgain, world } from './world.ts';

/**
 * (f) A new Mac, an empty folder, and the backup that the release has made. The owner has their phone and their key.
 * `fault`: what is missing in the data that comes out of the backup.
 */
export async function openRestored(t: TestContext, packed: Buffer, fault?: string): Promise<Opened> {
  const { folder } = unpacked(t, packed);
  const { seed, at, phone, found } = readBeside(folder);
  const { backup } = await secretsOf(seed);
  const disk = join(folder, 'disk');
  const [set = ''] = setsIn(disk);
  const mac = newMac(t, { disk, key: await parseBundle(backup), set, startedAt: at + OFF_MS });
  if (fault !== undefined) {
    // The daemon places it at its start, and goes on from there when that is done already.
    await step3(mac);
    const db = new DatabaseSync(dataDir(mac.root).database);
    db.exec(fault);
    db.close();
  }
  const w = await world(t, NOW, {
    ...{ clockOff: at + OFF_MS - Date.now(), phoneKeys: phoneKeysOf(seed) },
    backup: { root: disk, key: backup },
    again: { root: mac.root, secrets: mac.secrets },
  });
  const { d } = w;
  // It keeps the key that it signs its calls with, and makes a new one to approve with, as the app does (SEC-172).
  d.phone.approve = keyOf(seed, 'phone approval after a restore');
  const { qr } = d.host.port('pairing').begin();
  await d.phone.pair(qr, { rePair: { deviceId: phone.id, epoch: phone.epoch } });
  await d.phone.call('POST', '/sync/ledger', { entries: [] });
  await until('the ledger', () => !d.host.port('ledgerPort').pending(d.phone.id));
  await d.phone.snapshot();
  await rested(d);
  await resume(d.phone);
  await ready(d);
  await signsAgain(d);
  return { w, found };
}
