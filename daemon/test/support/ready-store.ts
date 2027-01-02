import './no-lock.ts';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import { type OpenedStore, type StoreOptions, openStore } from '../../src/store/index.ts';
import { migrate, shippedMigrations } from '../../src/store/migrate.ts';
import { FakeClock } from './fake-clock.ts';

/**
 * The real store on a new database that has had every migration already. Nearly every test begins with an empty one, and
 * running all migrations again for each took a fifth of the time of the suite. A test of the migrations, of the
 * start (`fakeStart` by itself), or with a daemon in a process of its own, uses `openStore` and runs them.
 */
export function readyStore(o: StoreOptions): OpenedStore {
  if (o.migrations === undefined && !existsSync(o.dir.database))
    writeFileSync(o.dir.database, readyDatabase(), { mode: 0o600, flag: 'wx' });
  return openStore(o);
}

let ready: Buffer | undefined;

/** Made by the real migrations, once in a run of the whole suite, or once in a process when a file is run alone. */
function readyDatabase(): Buffer {
  if (ready !== undefined) return ready;
  const shared = process.env['XINU_TEST_DATABASE'];
  if (shared !== undefined && existsSync(shared)) return (ready = readFileSync(shared));
  ready = migrated();
  if (shared !== undefined) {
    writeFileSync(`${shared}.${process.pid}`, ready);
    renameSync(`${shared}.${process.pid}`, shared);
  }
  return ready;
}

function migrated(): Buffer {
  const folder = mkdtempSync(join(tmpdir(), 'xr-'));
  try {
    const file = join(folder, 'ready.db');
    // Only what the migrations make. What belongs to one database alone, such as its key, comes when the copy is opened.
    const db = openDatabase(file, { waitMs: 0 });
    migrate(db, shippedMigrations(), new FakeClock().now());
    db.close();
    return readFileSync(file);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
