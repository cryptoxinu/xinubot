import { cpSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { openKeep, packFolder } from '../../../tools/src/released/xkeep.ts';
import { deriveBundle } from '../../src/backup/recovery-key.ts';
import { FakeVault } from '../support/fake-vault.ts';
import { HostMemory } from '../support/host-memory.ts';
import { until } from '../support/model-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import { bytesOf, keyOf, privateTextOf } from './keys.ts';
import type { World } from './part.ts';
import { MIDDLE, PARTS } from './parts/index.ts';
import { ready, world } from './world.ts';

/** A night in winter, 25 minutes before the backup of the night. */
const MADE_AT = Date.UTC(2026, 11, 1, 3, 5);
/** What waits for the owner waits an hour, so a kept installation is opened within it, when that backup is due. */
const OFF_MS = 40 * 60_000;
const ZONE = 'UTC';
/** The build of today has no number before its release. It is newer than all that were kept. */
const NOW = '9999.0.0';

/** What stands beside the data folder: the Mac, the phone, and what a user should find. No private key is in it. */
interface Beside {
  v: 1;
  /** From this word come all keys (`keys.ts`). */
  seed: string;
  at: number;
  mac: { memory: JsonObject; vault: string; secrets: Record<string, string> };
  phone: { id: string; epoch: number; daemonPub: string; hostTag: string | null };
  found: Record<string, JsonObject>;
}

const secretsOf = async (
  seed: string,
): Promise<{ identity: string; backup: string; fingerprint: string }> => {
  const bundle = await deriveBundle(bytesOf(seed, 'backup'));
  return {
    identity: privateTextOf(seed, 'daemon'),
    ...{ backup: JSON.stringify(bundle), fingerprint: bundle.fingerprint },
  };
};
const phoneKeysOf = (seed: string) => ({
  sign: keyOf(seed, 'phone'),
  approve: keyOf(seed, 'phone approval'),
});

/** The days and hours of the daemon follow the phone of the owner. */
async function carriesPhone(d: WholeDaemon): Promise<void> {
  await d.phone.sync();
  await d.phone.connect();
  d.phone.presence('idle', ZONE);
  await until('the zone', () => d.rows('SELECT 1 FROM devices WHERE time_zone = ?', ZONE).length > 0);
  d.phone.drop();
}

/**
 * An installation of the release `version` with everything that the parts put into it, as one file: its folder at the
 * moment in which the Mac lost its power, a backup, and what stands beside it. `then` may do with the daemon that made it
 * what it likes: nothing of that is kept.
 */
export async function makeInstallation(
  t: TestContext,
  version: string,
  then: (w: World) => Promise<void> = () => Promise.resolve(),
): Promise<Buffer> {
  const seed = version;
  const keep = join(dirname(tempRoot(t)), 'keep');
  const disk = join(keep, 'disk');
  mkdirSync(disk, { recursive: true });
  const { identity, backup, fingerprint } = await secretsOf(seed);
  const installation = bytesOf(seed, 'installation').subarray(0, 16).toString('base64url');
  const w = await world(t, version, {
    ...{ clockOff: MADE_AT - Date.now(), phoneKeys: phoneKeysOf(seed), backup: { root: disk, key: backup } },
    vault: new FakeVault({ host: bytesOf(seed, 'vault'), installation }),
    secrets: { 'daemon.identity': identity },
  });
  const { d } = w;
  const found: Beside['found'] = {};
  const faults: Error[] = [];
  try {
    await ready(d);
    await carriesPhone(d);
    for (const part of PARTS) {
      // The last ones leave something in the middle, and a backup is of a daemon at rest.
      if (part === MIDDLE[0]) {
        await d.mac.call('daemon.backup_configure', { label: 'Disk', fingerprint });
        await rested(d);
        await d.host.port('backupService').idle();
      }
      try {
        found[part.name] = await part.put(w);
      } catch (e) {
        faults.push(new Error(`the part ${part.name} cannot be put`, { cause: e }));
      }
    }
    // All of them are named, also those behind the first.
    if (faults.length > 0) throw new AggregateError(faults);
    // In one step, so that nothing is written between two files: what is there is what a cut of the power leaves.
    cpSync(d.root, join(keep, 'data'), {
      recursive: true,
      // The ways into a daemon that runs, and the room that it holds free, are made anew by the next one.
      filter: (from) => !lstatSync(from).isSocket() && from !== join(d.root, 'run', 'spare'),
    });
    const ofSeed = ['daemon.identity', 'backup.key'];
    const secrets = Object.fromEntries([...d.mac.secrets].filter(([name]) => !ofSeed.includes(name)));
    const beside: Beside = {
      ...{ v: 1, seed, at: d.host.clock.now(), found },
      mac: { memory: d.mac.memory.kept(), vault: installation, secrets },
      phone: {
        id: d.phone.id,
        epoch: d.phone.epoch,
        daemonPub: d.phone.daemonPub,
        hostTag: d.phone.hostTag ?? null,
      },
    };
    writeFileSync(join(keep, 'beside.json'), `${JSON.stringify(beside, null, 1)}\n`);
    const packed = packFolder(keep);
    await then(w);
    return packed;
  } finally {
    w.letGo();
  }
}

export interface Opened {
  w: World;
  found: Record<string, JsonObject>;
}

/** The folder of one, before any daemon has opened it. */
export function unpacked(t: TestContext, packed: Buffer): { folder: string; database: string } {
  const folder = join(dirname(tempRoot(t)), 'kept');
  mkdirSync(folder);
  openKeep(packed, folder);
  return { folder, database: join(folder, 'data', 'xinu.db') };
}

/** Starts the build of today on a kept installation. `fault`: what a wrong migration would do to it. */
export async function openInstallation(t: TestContext, packed: Buffer, fault?: string): Promise<Opened> {
  const { folder, database } = unpacked(t, packed);
  if (fault !== undefined) {
    const db = new DatabaseSync(database);
    db.exec(fault);
    db.close();
  }
  const { seed, at, mac, phone, found } = JSON.parse(
    readFileSync(join(folder, 'beside.json'), 'utf8'),
  ) as Beside;
  const { identity, backup } = await secretsOf(seed);
  const w = await world(t, NOW, {
    ...{ clockOff: at + OFF_MS - Date.now(), phoneKeys: phoneKeysOf(seed) },
    backup: { root: join(folder, 'disk'), key: backup },
    again: {
      root: join(folder, 'data'),
      secrets: { ...mac.secrets, 'daemon.identity': identity },
      mac: {
        memory: HostMemory.from(mac.memory),
        vault: new FakeVault({ host: bytesOf(seed, 'vault'), installation: mac.vault }),
      },
    },
  });
  Object.assign(w.d.phone, { ...phone, hostTag: phone.hostTag ?? undefined });
  await ready(w.d);
  await w.d.phone.snapshot();
  return { w, found };
}
