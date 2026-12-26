import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RouteId, UpdateSeen, UpdateStatus } from '@xinu/proto';
import { COMMIT } from '../build-info.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { DaemonModule, Host, PortMap } from '../host.ts';
import { LedgerFile } from '../ledger/file.ts';
import type { Logger } from '../log.ts';
import { snapshotOf } from '../restore/fetch.ts';
import { RestoreFiles } from '../restore/journal.ts';
import type { RestoreReport } from '../restore/report.ts';
import { type RouteInput, mount } from '../routes.ts';
import { type DataDir, dataDir, openDataDir } from '../store/datadir.ts';
import { openDatabase } from '../store/driver-node-sqlite.ts';
import type { OpenedStore, SqlDriver } from '../store/index.ts';
import { UpdateFiles } from './journal.ts';
import type { Why } from './release.ts';
import { isReadable, snapshotNote } from './snapshot.ts';

/**
 * Xinu Host starts the daemon this way when it has fallen five times (R-542): it answers the devices of the owner, says
 * what is wrong, and does nothing else. It works on a small database of its own and changes nothing of the owner's data, so
 * that also a database that is broken, half restored or on a full disk cannot keep it down.
 */
export const OPEN_IN_RESCUE: ReadonlySet<RouteId> = new Set<RouteId>([
  ...(['POST /hello', 'GET /update'] as const),
]);
export const inRescue = (): XinuError =>
  new XinuError('conflict', 'Xinu Bot does not come up. The page "Update" says why', {
    reason: 'update_waits',
  });

/** Below this nothing on this disk works. */
const NO_ROOM = 50 * 1000 ** 2;
/** Bytes for nothing, which are given up here: enough for the small database on a full disk. */
const SPARE_BYTES = 8 * 1024 * 1024;
const spareOf = (root: string): string => join(root, 'run', 'spare');
const doorOf = (root: string): string => join(root, 'run', 'door.json');

type Row = Record<string, string | number | null>;
/** Who may come in: the devices with their public keys, and the epoch that they sign under. No secret is in it. */
interface Door {
  v: 1;
  epoch: number;
  devices: Row[];
  keys: Row[];
}
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

function doorIn(r: Reader): Door {
  const rows = (sql: string): Row[] => r.prepare(sql).all() as Row[];
  return {
    ...{ v: 1, epoch: Number(rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value']) },
    // What a device will know a restored daemon by is a secret, and nobody needs it here.
    devices: rows("SELECT * FROM devices WHERE state = 'enrolled' ORDER BY id").map((d) => ({
      ...d,
      continuity: null,
    })),
    keys: rows("SELECT * FROM approval_keys WHERE state = 'active' ORDER BY key_id"),
  };
}

/** The list for a start in rescue that cannot read the database. A stop in the middle leaves the one before. */
export function writeDoor(root: string, r: Reader): void {
  const text = JSON.stringify(doorIn(r));
  const door = doorOf(root);
  if (existsSync(door) && readFileSync(door, 'utf8') === text) return;
  const part = `${door}.part`;
  rmSync(part, { force: true });
  writeFileSync(part, text, { flag: 'wx', mode: 0o600, flush: true });
  renameSync(part, door);
}

const smallOf = (root: string): string => join(new UpdateFiles(root).folder, 'rescue');
/** Whether the start before this one was in rescue. True until `readyRescue`. */
export const wasInRescue = (root: string): boolean => existsSync(smallOf(root));

/** At each good start: what a start in rescue needs when the database cannot be read, and room for it. */
export function readyRescue(root: string, r: Reader): void {
  writeDoor(root, r);
  rmSync(smallOf(root), { recursive: true, force: true });
  // Not noughts, which a disk may keep without any room for them.
  if (!existsSync(spareOf(root)))
    writeFileSync(spareOf(root), randomBytes(SPARE_BYTES), { mode: 0o600, flush: true });
}

/**
 * The first source that knows a device: the data as it lies there, the list beside it, the copy from before the update.
 * None from before a restore counts: it ended the trust of every device, and no line of the ledger says so.
 */
function findDoor(root: string, log: Logger): Door | null {
  const fromDatabase = (path: string) => (): Door => {
    const db = openDatabase(path, { waitMs: 1000, readOnly: true });
    try {
      return doorIn(db);
    } finally {
      db.close();
    }
  };
  const sources: (() => Door)[] = [
    fromDatabase(dataDir(root).database),
    () => JSON.parse(readFileSync(doorOf(root), 'utf8')) as Door,
    fromDatabase(snapshotOf(root).database),
  ];
  let least = restoredAt(root);
  for (const read of sources) {
    try {
      const d = read();
      if (!Number.isSafeInteger(d.epoch) || ![...d.devices, ...d.keys].every(isRow) || d.epoch < least)
        continue;
      if (d.devices.length > 0) return d;
      least = d.epoch;
    } catch (e) {
      log.error('rescue.source', e);
    }
  }
  return null;
}

/** The epoch that the last restore began; 0 without one. A way back to the build before keeps the devices. */
function restoredAt(root: string): number {
  const report = new RestoreFiles(root).report<RestoreReport>();
  return report?.kind === 'restore' ? report.epoch : 0;
}

/** What the ledger says was revoked stays revoked, however old the source is. */
function revokedIn(root: string): Set<string> {
  const lines = LedgerFile.salvage(join(root, 'ledger', 'revocations.jsonl'));
  return new Set(
    lines.flatMap(({ entry }) =>
      entry.kind === 'device' ? [entry.deviceId, ...entry.keyIds] : entry.kind === 'key' ? [entry.keyId] : [],
    ),
  );
}

/** Rows of another schema: the columns that both have, and one that does not fit is left out. */
function put(db: SqlDriver, table: string, rows: readonly Row[], log: Logger): void {
  const has = new Set(
    db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c) => String(c['name'])),
  );
  for (const row of rows) {
    const names = Object.keys(row).filter((n) => has.has(n));
    try {
      db.prepare(
        `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
      ).run(names.map((n) => row[n] ?? null));
    } catch (e) {
      log.error('rescue.row', e, { table });
    }
  }
}

/** The small folder that the rescue works in, made anew each time. */
export function rescueDir(root: string): DataDir {
  const folder = smallOf(root);
  for (const path of [spareOf(root), folder]) rmSync(path, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  return openDataDir(folder);
}
export function openRescue(root: string, dir: DataDir, open: () => OpenedStore, log: Logger): OpenedStore {
  open().close();
  const door = findDoor(root, log);
  const gone = revokedIn(root);
  const db = openDatabase(dir.database, { waitMs: 1000 });
  try {
    if (door !== null) {
      const devices = door.devices.filter((d) => !gone.has(String(d['id'])));
      const ids = new Set(devices.map((d) => d['id']));
      put(db, 'devices', devices, log);
      const keys = door.keys.filter((k) => !gone.has(String(k['key_id'])) && ids.has(k['device_id'] ?? null));
      put(db, 'approval_keys', keys, log);
      // The store lets the epoch only rise.
      db.prepare("UPDATE meta SET value = ? WHERE key = 'epoch' AND CAST(value AS INTEGER) < ?").run([
        String(door.epoch),
        door.epoch,
      ]);
    }
    db.prepare("UPDATE meta SET value = '1' WHERE key = 'paused'").run([]);
  } finally {
    db.close();
  }
  return open();
}

/** Why it does not come up, as far as it can be seen from outside. */
export function whyDown(root: string, free = (): number => roomOn(root)): Why {
  try {
    if (free() < NO_ROOM) return 'disk_low';
    if (new UpdateFiles(root).back() !== null || new RestoreFiles(root).journal() !== null)
      return 'not_restored';
    const wasChanged = isReadable(dataDir(root).database) === false;
    if (wasChanged && (snapshotNote(root) === null || isReadable(snapshotOf(root).database) !== true))
      return 'no_copy';
  } catch {
    // What cannot be looked at says no more than that it falls.
  }
  return 'falls';
}
const roomOn = (root: string): number => {
  const { bavail, bsize } = statfsSync(root);
  return bavail * bsize;
};

/** What nobody may ask for here says so. */
const closed = <K extends keyof PortMap>(): PortMap[K] =>
  new Proxy(
    {},
    {
      get() {
        throw inRescue();
      },
    },
  ) as PortMap[K];

/** The one page that is left. */
export function rescueModule(o: { root: string; version: () => string }): DaemonModule {
  let host: Host;
  let seen: UpdateSeen | null = null;
  return {
    name: 'update',
    core: true,
    requires: ['helper'],
    wire(h) {
      host = h;
      h.provide('engine', closed<'engine'>());
      h.provide('pauseSwitch', closed<'pauseSwitch'>());
      h.provide('audit', closed<'audit'>());
      h.extend('healthParts', (health) => health.also(() => [{ component: 'update', state: 'rescue' }]));
      const since = h.clock.now();
      mount<RouteInput, UpdateStatus>('GET /update', {
        async prepare() {
          seen = await host
            .port('helper')
            .call('system.update.state', {})
            .catch(() => null);
        },
        handle: () => ({
          status: 200,
          response: {
            current: { version: o.version(), commit: COMMIT },
            state: { state: 'rescue', reason: whyDown(o.root), version: o.version(), at: since },
            ways: seen?.updater === true ? 'ready' : 'no_updater',
            ...(seen?.updaterVersion === undefined ? {} : { updater: seen.updaterVersion }),
          },
        }),
      });
    },
  };
}
