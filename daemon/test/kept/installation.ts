import { cpSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { inspect } from 'node:util';
import { openKeep, packFolder } from '../../../tools/src/released/xkeep.ts';
import { until } from '../support/model-lab.ts';
import { tempRoot } from '../support/temp-store.ts';
import { rested } from '../support/used-daemon.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import {
  type Opened,
  openFolder,
  phoneKeysOf,
  readBeside,
  secretsOf,
  vaultOf,
  writeBeside,
} from './beside.ts';
import { bytesOf } from './keys.ts';
import type { World } from './part.ts';
import { MIDDLE, PARTS } from './parts/index.ts';
import { ready, world } from './world.ts';

/** A night in winter, 25 minutes before the backup of the night. */
const MADE_AT = Date.UTC(2026, 11, 1, 3, 5);
const ZONE = 'UTC';
/** The build of today has no number before its release. It is newer than all that were kept. */
export const NOW = '9999.0.0';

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
  const { identity, backup, fingerprint, forms } = await secretsOf(seed);
  const installation = bytesOf(seed, 'installation').subarray(0, 16).toString('base64url');
  const w = await world(t, version, {
    ...{ clockOff: MADE_AT - Date.now(), phoneKeys: phoneKeysOf(seed), backup: { root: disk, key: backup } },
    vault: vaultOf(seed, installation),
    secrets: { 'daemon.identity': identity, 'errands.key': forms },
  });
  const { d } = w;
  const found: Opened['found'] = {};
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
    // All of them are named, also those behind the first. A report of a test run may print the message alone.
    if (faults.length > 0)
      throw new AggregateError(faults, faults.map((f) => `${f.message}: ${inspect(f.cause)}`).join('\n'));
    // In one step, so that nothing is written between two files: what is there is what a cut of the power leaves.
    cpSync(d.root, join(keep, 'data'), {
      recursive: true,
      // The ways into a daemon that runs, and the room that it holds free, are made anew by the next one.
      filter: (from) => !lstatSync(from).isSocket() && from !== join(d.root, 'run', 'spare'),
    });
    writeBeside(keep, w, { seed, found, vault: installation });
    const packed = packFolder(keep);
    await then(w);
    return packed;
  } finally {
    w.letGo();
  }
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
  return openFolder(t, folder, { version: NOW });
}

/** The same at the hour it is now, for a phone that a person holds. `code`: the text of a new code to connect one. */
export async function tryOut(
  t: TestContext,
  packed: Buffer,
): Promise<Opened & { code: () => Promise<string> }> {
  const { folder } = unpacked(t, packed);
  const off = Date.now() - readBeside(folder).at;
  const opened = await openFolder(t, folder, { version: NOW, off });
  return {
    ...opened,
    code: async () => String((await opened.w.d.mac.call('daemon.pairing_begin', {})).qr),
  };
}
