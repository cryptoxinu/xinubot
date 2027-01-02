import { behindOf } from '../../engine/behind.ts';
import type { Reader } from '../../engine/rows.ts';
import { type AutomationId, nameOf } from '../automation.ts';
import { bareKey } from './kinds.ts';
import { findBehindKey } from './port.ts';

/** So many automations stand one behind the other at most (rule 40). */
const LONGEST = 3;

/** Whether an automation that this run started would close a circle, or make a chain that is too long. */
export const leadsBack = (r: Reader, id: AutomationId, run: string): boolean =>
  chainsOf(r, run).some((chain) => chain.length >= LONGEST || chain.includes(nameOf(id)));

/** The automations that led to this run, the nearest first: one list for each of what was folded into a firing. */
function chainsOf(r: Reader, run: string, seen: readonly string[] = []): string[][] {
  const own = r
    .prepare(
      `SELECT o.id, o.bot, o.automation AS slug FROM runs x JOIN runs a ON a.id = x.root_id
         JOIN occurrences o ON o.id = ifnull(a.occurrence_id, iif(a.request_ref GLOB 'occ:*', substr(a.request_ref, 5), NULL))
       WHERE x.id = ?`,
    )
    .get([run]);
  // Code has done it for others, as writing what they have changed in a tracker into its sheet (L94).
  if (own === undefined) return behindOf(r, run).flatMap((by) => chainsOf(r, by, seen));
  const id = String(own['id']);
  const name = nameOf({ bot: String(own['bot']), slug: String(own['slug']) });
  if (seen.includes(id) || seen.length >= LONGEST) return [[name]];
  const before = r
    .prepare('SELECT trigger_key AS key FROM occurrences WHERE id = ?1 OR folded_into = ?1')
    .all([id])
    .flatMap(({ key }) => runsBehind(r, bareKey(String(key))))
    .flatMap((by) => chainsOf(r, by, [...seen, id]));
  return before.length === 0 ? [[name]] : before.map((chain) => [name, ...chain]);
}
/** The runs of ours whose work a firing was about: that of another bot, a change in a tracker, or what a connection says. */
function runsBehind(r: Reader, key: string): string[] {
  const [, kind, what = ''] = /^(b|r):([a-z]+_[0-9A-Z]+)/.exec(key) ?? [];
  if (kind === undefined) return findBehindKey(key)?.(r, key) ?? behindOf(r, key);
  if (what.startsWith('run_')) return [what];
  const row = r
    .prepare(
      kind === 'b'
        ? 'SELECT root_run_id AS run FROM tasks WHERE id = ?'
        : 'SELECT run_id AS run FROM record_history WHERE id = ?',
    )
    .get([what]);
  return typeof row?.['run'] === 'string' ? [row['run']] : [];
}
