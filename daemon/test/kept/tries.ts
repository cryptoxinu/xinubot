import { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { byVersion } from '../../../tools/src/released/folder.ts';
import { dataDir } from '../../src/store/datadir.ts';
import { tempStore } from '../support/temp-store.ts';
import type { Opened } from './beside.ts';
import type { Letter, Way } from './part.ts';
import { PARTS } from './parts/index.ts';

export interface Fault {
  part: string;
  letter: Letter | 'a';
  why: string;
}

const SCHEMA = 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name';

/** (a) The tables are those of a new installation, and every row still fits them. It stops the daemon, so it comes last. */
export async function triesTables(t: TestContext, { w }: Opened): Promise<Fault[]> {
  const said = (rows: Record<string, unknown>[]): string[] => rows.map((r) => JSON.stringify(r));
  // The store lets nobody ask for its own tables, and no other reader in while it runs.
  await w.d.stop();
  const db = new DatabaseSync(dataDir(w.d.root).database, { readOnly: true });
  const ask = (sql: string): Record<string, unknown>[] => db.prepare(sql).all();
  const now = said(ask(SCHEMA));
  const fresh = said(tempStore(t).raw((x) => x.prepare(SCHEMA).all()));
  const differs = [...now.filter((x) => !fresh.includes(x)), ...fresh.filter((x) => !now.includes(x))];
  const broken = said([
    ...ask('PRAGMA foreign_key_check'),
    ...ask('PRAGMA integrity_check').filter((r) => r['integrity_check'] !== 'ok'),
  ]);
  db.close();
  return [...differs, ...broken].map((why) => ({ part: 'tables', letter: 'a', why }));
}

/** (b) to (e): does with every part what a user does. All are tried, also behind one that fails. */
export async function triesParts(
  { w, found }: Opened,
  o: { version?: string; only?: readonly string[]; way?: Way } = {},
): Promise<Fault[]> {
  const { version, only, way } = o;
  const faults: Fault[] = [];
  for (const { name, letter, since, tries, returns } of PARTS) {
    if (only !== undefined && !only.includes(name)) continue;
    // `byVersion` puts the newest first.
    if (version !== undefined && since !== undefined && byVersion(version, since) > 0) continue;
    try {
      const its = found[name];
      if (its === undefined) throw new Error('the kept installation has nothing of this part');
      await (way === undefined || returns === undefined ? tries(w, its) : returns(w, its, way));
    } catch (e) {
      faults.push({ part: name, letter, why: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    }
  }
  return faults;
}
