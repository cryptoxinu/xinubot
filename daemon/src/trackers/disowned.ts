import { named } from '../gateway/card-lines.ts';
import type { Disowned } from '../gateway/ports.ts';
import type { Tx } from '../store/index.ts';
import { findRow, revisionOf } from './rows.ts';
import { settle } from './store.ts';

/**
 * What devices that were never the owner's have written into trackers, by hand and through their runs. It counts as text
 * from outside from now on, for every bot that reads it. The rows stay, as the owner may have worked with them since.
 */
export function takeBackRows(t: Tx, { devices, runs }: Disowned): string[] {
  const theirs = t
    .prepare(
      `SELECT * FROM record_history WHERE device_id IN (SELECT value FROM json_each(?1))
         OR run_id IN (SELECT value FROM json_each(?2)) ORDER BY id`,
    )
    .all([JSON.stringify(devices), JSON.stringify(runs)])
    .map(revisionOf);
  const mark = t.prepare("UPDATE record_history SET origin = 'untrusted', labels = ? WHERE id = ?");
  for (const x of theirs) mark.run([JSON.stringify({ ...x.labels, untrusted: true }), x.id]);
  const rows = [...new Set(theirs.map((x) => x.recordId))];
  const trackers = new Set<string>();
  for (const id of rows) {
    settle(t, id);
    const row = findRow(t, id);
    if (row !== null) trackers.add(row.collection);
  }
  return rows.length === 0
    ? []
    : [
        `It had written in your trackers: ${named([...trackers])} (${rows.length} ${rows.length === 1 ? 'row' : 'rows'}). The rows stay and count as words from outside. What changed of each takes it back.`,
      ];
}
