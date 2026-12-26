import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import type { SqlDriver } from '../../src/store/driver.ts';
import { openDatabase } from '../../src/store/driver-node-sqlite.ts';
import type { OpenedStore, StoreOptions } from '../../src/store/index.ts';
import { readyStore } from './ready-store.ts';

/**
 * The real store, which never waits for the disk itself. What a process has written stays with the system when it is
 * killed, so only a test that pulls the plug would see a difference. It changes `fs` for the whole process.
 */
export function quickStore(o: StoreOptions): OpenedStore {
  fs.fsyncSync = () => undefined;
  syncBuiltinESMExports();
  let db: SqlDriver | undefined;
  const open = o.openDriver ?? openDatabase;
  const store = readyStore({ ...o, openDriver: (...a) => (db = open(...a)) });
  // The last one that was opened is the one in use.
  db?.exec('PRAGMA synchronous = OFF');
  return store;
}
