import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type TestContext, test } from 'node:test';
import type { FeaturesAnswer, JsonObject } from '@xinu/proto';
import { newKey } from '@xinu/proto/keys';
import { until } from '../support/scripted-client.ts';
import { tempRoot } from '../support/temp-store.ts';
import { leavesTryOut } from '../support/try-used.ts';
import { ENCLAVE, Shelf, UpdateMac } from '../support/update-lab.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';

/** What lies in the data folder, by name and content, without what a start writes for itself. */
function dataOf(mac: UpdateMac): Record<string, string> {
  const names = readdirSync(mac.root).filter((n) => n.startsWith('xinu.db'));
  return Object.fromEntries(names.map((n) => [n, readFileSync(join(mac.root, n)).toString('base64')]));
}
async function paired(t: TestContext): Promise<UpdateMac> {
  const mac = new UpdateMac(t, await Shelf.open(t));
  await mac.up();
  await mac.pair();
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
  loseData(mac);
  writeFileSync(join(mac.root, 'xinu.db'), 'this is no database '.repeat(1000));
  const before = dataOf(mac);
  await assert.rejects(mac.up(), /did not come up/);

  await mac.inRescue();
  const s = await mac.status();
  assert.deepEqual([s.state?.state, s.state?.reason, s.current.version], ['rescue', 'falls', '1.0.0']);
  assert.equal(await row(mac), 'rescue');
  // It knows no phone, and Xinu Host has to wake them now.
  assert.equal(mac.daemon.helper.alarms, null);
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

test('R-569: a copy for a try-out does not outlive the start of a rescue, which needs no database for that', async (t) => {
  const mac = await paired(t);
  loseData(mac);
  writeFileSync(join(mac.root, 'xinu.db'), 'this is no database '.repeat(1000));
  const isGone = leavesTryOut(mac.root);
  await mac.inRescue();
  await until(isGone, 'the end of the copy');
  assert.equal((await mac.status()).state?.state, 'rescue');
  await mac.down();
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
  loseData(mac);
  copyFileSync(old, door);
  await mac.inRescue();
  await assert.rejects(mac.status());
  await mac.down();
});

/** The database is gone, and with it all that only it knew. */
const loseData = (mac: UpdateMac): void => {
  for (const name of Object.keys(dataOf(mac))) rmSync(join(mac.root, name));
};

test('R-542: the list follows each pairing and each removal at once', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  await mac.up();
  await mac.pair();
  await mac.down();
  const data = new Map(Object.keys(dataOf(mac)).map((n) => [n, readFileSync(join(mac.root, n))]));
  const giveBack = (): void => {
    loseData(mac);
    for (const [name, bytes] of data) writeFileSync(join(mac.root, name), bytes, { mode: 0o600 });
  };
  loseData(mac);
  await mac.inRescue();
  assert.equal((await mac.status()).state?.state, 'rescue', 'it paired a moment ago');
  await mac.down();

  giveBack();
  await mac.up();
  await mac.daemon.helper.call('daemon.device_revoke', { deviceId: mac.phone.id });
  await mac.down();
  // The ledger would keep it out as well, so it goes too.
  loseData(mac);
  rmSync(join(mac.root, 'ledger'), { recursive: true });
  await mac.inRescue();
  await assert.rejects(mac.status(), 'it was removed a moment ago');
  await mac.down();
});

test('R-542: a device that is removed before the update has its turn to work is not on the list either', async (t) => {
  const root = tempRoot(t);
  // The modules begin one after another, and the vault stands before the update.
  // It is not ready before the stop, which it hears of like every module.
  const never = (_: unknown, { signal }: { signal: AbortSignal }): Promise<void> =>
    new Promise((resolve) => signal.addEventListener('abort', () => resolve()));
  const d = await wholeDaemon(t, [], {
    ...{ root, isNew: true },
    swap: (m) => (m.name === 'vault' ? { ...m, work: never } : m),
  });
  await d.mac.call('daemon.device_revoke', { deviceId: d.phone.id });
  await d.stop();
  assert.ok(!d.lines.some((l) => l.includes('"module":"vault"')), 'the update had its turn');
  const door = JSON.parse(readFileSync(join(root, 'run', 'door.json'), 'utf8')) as {
    devices: { id: string }[];
  };
  const trusted = d.rows("SELECT id FROM devices WHERE state = 'enrolled' ORDER BY id").map((r) => r['id']);
  assert.ok(trusted.length > 0 && !trusted.includes(d.phone.id));
  assert.deepEqual(
    door.devices.map((x) => x.id),
    trusted,
  );
});

test('R-542: a device that took the place of another is on the list at once, and the other is not', async (t) => {
  const mac = await paired(t);
  const { phone } = mac;
  const former = phone.id;
  restore(mac);
  await mac.up();
  phone.approve = newKey();
  const { qr } = await mac.daemon.helper.call('daemon.pairing_begin', {});
  await phone.pair(qr, { ...ENCLAVE, rePair: { deviceId: former, epoch: phone.epoch } });
  await mac.down();
  const door = readFileSync(join(mac.root, 'run', 'door.json'), 'utf8');
  assert.deepEqual([door.includes(phone.id), door.includes(former)], [true, false]);
  loseData(mac);
  await mac.inRescue();
  assert.equal((await mac.status()).state?.state, 'rescue');
  await mac.down();
});

test('R-542: a list that cannot be written keeps nobody from pairing', async (t) => {
  const mac = new UpdateMac(t, await Shelf.open(t));
  await mac.up();
  const door = join(mac.root, 'run', 'door.json');
  await until(() => existsSync(door), 'the list of the start');
  rmSync(door);
  mkdirSync(join(door, 'in the way'), { recursive: true });
  await mac.pair();
  await mac.phone.snapshot();
  assert.ok(mac.daemon.lines().some((l) => l.includes('"update.door"')));
  await mac.down();
});

/** What a phone will know the restored daemon by. The list of who may come in is written after it. */
async function gives(mac: UpdateMac): Promise<string> {
  const secret = randomBytes(32).toString('base64url');
  await mac.up();
  await mac.phone.change('POST', '/devices/continuity', { secret });
  await mac.down();
  rmSync(join(mac.root, 'run', 'door.json'));
  await mac.up();
  await mac.known();
  await mac.down();
  return secret;
}
/**
 * What a restore does to the devices: their trust ends under a new epoch, and no ledger line says so. The next start knows
 * by the note of the restore that it was one, and else writes such a line.
 */
function restore(mac: UpdateMac): void {
  const note = JSON.stringify([{ kind: 'restore', set: 'a set', startedAt: 1, at: 1 }]);
  mac.change(`INSERT INTO meta (key, value, created_at) VALUES ('restored_from', '${note}', 1)`);
  mac.change("UPDATE devices SET state = 'revoked', revoked_at = 1");
  mac.change("UPDATE approval_keys SET state = 'retired', retired_at = 1, retired_why = 'revoked'");
  mac.change("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'epoch'");
}

/** The copy from before an update, which stays beside the data for the way back. */
function leaveCopy(mac: UpdateMac, database: Buffer): void {
  const copy = join(mac.root, 'previous', 'snapshot');
  mkdirSync(copy, { recursive: true });
  writeFileSync(join(copy, 'xinu.db'), database, { mode: 0o600 });
}

test('R-542: after a restore no older list lets in the devices from before it', async (t) => {
  const mac = await paired(t);
  const secret = await gives(mac);
  assert.ok(!readFileSync(join(mac.root, 'run', 'door.json'), 'utf8').includes(secret));
  leaveCopy(mac, readFileSync(join(mac.root, 'xinu.db')));
  await mac.inRescue();
  assert.equal((await mac.status()).state?.state, 'rescue', 'the control');
  await mac.down();

  restore(mac);
  await mac.inRescue();
  await assert.rejects(mac.status());
  await mac.down();

  // Nor when the database went bad right after it: the report of the restore knows its epoch.
  const [epoch] = mac.rows("SELECT value FROM meta WHERE key = 'epoch'");
  const report = { kind: 'restore', epoch: Number(epoch), checks: [] };
  writeFileSync(join(mac.root, 'restore', 'report.json'), JSON.stringify(report));
  loseData(mac);
  await mac.inRescue();
  await assert.rejects(mac.status());
  await mac.down();
});

test('R-542: a phone that is half through pairing again loses nothing by a rescue', async (t) => {
  const mac = await paired(t);
  const secret = await gives(mac);
  const { phone } = mac;
  const former = phone.id;
  const rePair = { deviceId: former, epoch: phone.epoch };
  const kept = (): string[] => mac.rows(`SELECT continuity FROM devices WHERE id = '${former}'`);
  const code = async (): Promise<string> => {
    phone.approve = newKey();
    return (await mac.daemon.helper.call('daemon.pairing_begin', {})).qr;
  };
  const before = readFileSync(join(mac.root, 'xinu.db'));
  restore(mac);

  // The daemon falls while the digits are compared: nobody is paired, and it says why nothing goes on.
  await mac.up();
  const claimed = await phone.raw(
    'POST',
    '/pair/complete',
    phone.claim(await code(), { ...ENCLAVE, rePair }),
    {
      unsigned: true,
    },
  );
  assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
  await mac.down();
  // The copy from before the update still knows it, and that trust has ended.
  leaveCopy(mac, before);
  await mac.inRescue();
  await assert.rejects(mac.status());
  const nonce = phone.nonce();
  for (const a of [
    await phone.status(),
    await phone.raw('POST', '/pair/successor', { nonce }, { unsigned: true }),
  ])
    assert.equal((a.body['details'] as { reason?: string }).reason, 'update_waits');
  await mac.down();
  rmSync(join(mac.root, 'previous'), { recursive: true });

  // It falls after both have said yes. The phone comes in, and that is not yet its first word to the daemon.
  await mac.up();
  await phone.pair(await code(), { ...ENCLAVE, rePair });
  assert.notEqual(phone.id, former);
  await mac.down();
  await mac.inRescue();
  assert.equal((await mac.status()).state?.state, 'rescue');
  await mac.down();
  assert.deepEqual(kept(), [secret]);

  await mac.up();
  await phone.raw('GET', '/devices');
  await mac.down();
  assert.deepEqual(kept(), ['']);
});

test('R-567: after a start in rescue what is on trial is off, the owner reads it once, and turns it on again', async (t) => {
  const mac = await paired(t);
  const isOn = async (): Promise<boolean[]> => {
    const { features } = (await mac.phone.call('GET', '/features')) as unknown as FeaturesAnswer;
    return features.map((f) => f.on);
  };
  await mac.up();
  const before = await isOn();
  assert.ok(before.length > 0 && before.every(Boolean));
  await mac.down();
  await mac.inRescue();
  await mac.down();
  await mac.up();
  assert.deepEqual(
    await isOn(),
    before.map(() => false),
  );
  assert.match(
    await mac.told('trial_parts_off'),
    /what is still on trial is off now: Lists that bots keep\./,
  );
  await mac.phone.change('POST', '/features/trackers', { on: true });
  await mac.down();
  await mac.up();
  assert.ok((await isOn()).every(Boolean), 'one rescue switches it off once');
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
