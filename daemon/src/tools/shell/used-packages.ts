import type { Reader } from '../../engine/rows.ts';
import type { PackageRef } from './packages.ts';

/**
 * Whether this bot has installed exactly this before, with the owner's word (rule 17). One without a version is never
 * known: what comes is another thing tomorrow. An install that failed does not count.
 */
export function wasInstalled(r: Reader, bot: string, p: PackageRef): boolean {
  if (p.version === null) return false;
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM actions a, json_each(a.target, '$.packages') e
         WHERE a.tool = 'shell' AND a.operation = 'run' AND a.bot = ? AND a.state = 'confirmed'
           AND json_extract(a.receipt, '$.ref.exitCode') = 0
           AND json_extract(e.value, '$.manager') = ? AND json_extract(e.value, '$.name') = ?
           AND json_extract(e.value, '$.version') = ? AND json_extract(e.value, '$.source') = ? LIMIT 1`,
      )
      .get([bot, p.manager, p.name, p.version, p.source]) !== undefined
  );
}
