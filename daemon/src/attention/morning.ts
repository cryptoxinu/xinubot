import type { DigestItem } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import type { Tx } from '../store/index.ts';

const KEY = 'morning_line:';

/**
 * One line of Xinu Bot itself for the next morning card. It wakes no model, sends nothing by itself and is told once. A
 * later one about the same takes its place.
 */
export function forMorning(t: Tx, about: string, line: { title: string; text: string }, now: number): void {
  t.prepare('INSERT OR REPLACE INTO meta (key, value, created_at) VALUES (?, ?, ?)').run([
    ...[`${KEY}${about}`, JSON.stringify(line), now],
  ]);
}
export const notInMorning = (t: Tx, about: string): void =>
  void t.prepare('DELETE FROM meta WHERE key = ?').run([`${KEY}${about}`]);

export const morningItems = (r: Reader): DigestItem[] =>
  r
    .prepare('SELECT key, value FROM meta WHERE key GLOB ? ORDER BY key')
    .all([`${KEY}*`])
    .map((row) => {
      const about = String(row['key']).slice(KEY.length);
      const { title, text } = JSON.parse(String(row['value'])) as { title: string; text: string };
      return {
        ...{ id: `xinu/${about}`, title, summary: text },
        ...{ source: { kind: 'xinu', ref: about }, asksOwner: false, actions: [] },
      };
    });
export const morningTold = (t: Tx): void =>
  void t.prepare('DELETE FROM meta WHERE key GLOB ?').run([`${KEY}*`]);
