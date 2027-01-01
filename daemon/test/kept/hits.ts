import type { DatabaseSync } from 'node:sqlite';
import { textMatches } from '../../../tools/src/leak-rules.ts';

/** So much is shown before a hit and behind it. */
const AROUND = 20;

/** What a rule for private things has hit, so that whoever reads it sees whether it is chance or a fault. */
export interface Hit {
  rule: string;
  file: string;
  /** The hit with what stands around it. All of it is made up, as everything in a kept installation. */
  around: string;
  /** The columns that hold it now. None: it stands in no row, or no more. */
  columns: string[];
}

/** The temporary folder that a Mac gives to one account. Its two names say whose it is, so a rule for private things hits it. */
const OF_ACCOUNT = /\/var\/folders\/\w\w\/\w{20,}/g;

/**
 * A text of an installation that was made here, without the name of the account in `temp`, the temporary folder of this
 * run by its real path. The folders of the owner lie in there, and the daemon writes down where they are. A release is made
 * on Linux, whose temporary folder names nobody. A page of the database can end within the name, so a piece of it goes too;
 * the folder of any other account stays, and is a hit.
 */
export const withoutTemp = (text: string, temp: string): string =>
  text.replace(OF_ACCOUNT, (folder) => (temp.includes(folder) ? '/tmp' : folder));

/** The same hits that `scanKeep` counts in these texts, which names no word of a finding. */
export function hitsIn(texts: readonly { path: string; text: string }[], db: DatabaseSync): Hit[] {
  return texts.flatMap(({ path, text }) =>
    text.split(/\r\n|\n|\r/).flatMap((line) =>
      [...textMatches(line)].flatMap(([rule, values]) =>
        [...new Set(values)].map((value): Hit => {
          const at = line.indexOf(value);
          const around = line.slice(Math.max(0, at - AROUND), at + value.length + AROUND);
          return { rule, file: path, around, columns: columnsWith(db, value) };
        }),
      ),
    ),
  );
}

function columnsWith(db: DatabaseSync, value: string): string[] {
  const all = db
    .prepare(
      `SELECT t.name AS tab, c.name AS col FROM sqlite_schema t JOIN pragma_table_info(t.name) c
       WHERE t.type = 'table' AND t.sql NOT LIKE '%VIRTUAL%' ORDER BY t.name, c.cid`,
    )
    .all();
  return all
    .map(({ tab, col }) => ({ tab: String(tab), col: String(col) }))
    .filter(({ tab, col }) => {
      const has = `SELECT 1 FROM "${tab}" WHERE instr(CAST("${col}" AS BLOB), CAST(? AS BLOB)) > 0 LIMIT 1`;
      return db.prepare(has).get(value) !== undefined;
    })
    .map(({ tab, col }) => `${tab}.${col}`);
}
