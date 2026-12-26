import type { TestContext } from 'node:test';
import { byVersion } from '../../../tools/src/released/folder.ts';
import { tempStore } from '../support/temp-store.ts';
import type { Opened } from './installation.ts';
import type { Letter } from './part.ts';
import { PARTS } from './parts/index.ts';

export interface Fault {
  part: string;
  letter: Letter | 'a';
  why: string;
}

const SCHEMA = 'SELECT type, name, tbl_name, sql FROM sqlite_schema ORDER BY type, name';

/** (a) The tables are those of a new installation, and every row still fits them. */
export function triesTables(t: TestContext, { w }: Opened): Fault[] {
  const said = (rows: Record<string, unknown>[]): string[] => rows.map((r) => JSON.stringify(r));
  const [now, fresh] = [w.d.rows(SCHEMA), tempStore(t).store.readTx((r) => r.prepare(SCHEMA).all())].map(
    said,
  );
  const differs = [
    ...(now ?? []).filter((x) => fresh?.includes(x) !== true),
    ...(fresh ?? []).filter((x) => now?.includes(x) !== true),
  ];
  const broken = said([
    ...w.d.rows('PRAGMA foreign_key_check'),
    ...w.d.rows('PRAGMA integrity_check').filter((r) => r['integrity_check'] !== 'ok'),
  ]);
  return [...differs, ...broken].map((why) => ({ part: 'tables', letter: 'a', why }));
}

/** (b) to (e): does with every part what a user does. All are tried, also behind one that fails. */
export async function triesParts(
  { w, found }: Opened,
  o: { version?: string; only?: readonly string[] } = {},
): Promise<Fault[]> {
  const { version, only } = o;
  const faults: Fault[] = [];
  for (const { name, letter, since, tries } of PARTS) {
    if (only !== undefined && !only.includes(name)) continue;
    // `byVersion` puts the newest first.
    if (version !== undefined && since !== undefined && byVersion(version, since) > 0) continue;
    try {
      const its = found[name];
      if (its === undefined) throw new Error('the kept installation has nothing of this part');
      await tries(w, its);
    } catch (e) {
      faults.push({ part: name, letter, why: e instanceof Error ? (e.stack ?? e.message) : String(e) });
    }
  }
  return faults;
}
