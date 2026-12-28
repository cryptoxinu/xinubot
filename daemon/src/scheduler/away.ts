import type { DigestItem, Labels } from '@xinu/proto';
import { awayAudience } from '../engine/automation-visibility.ts';
import { putNotice } from '../engine/health.ts';
import { type Reader, meta } from '../engine/rows.ts';
import { ORIGIN } from '../engine/usage.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { isMorningNear } from './attention.ts';
import { dollars } from './cost-line.ts';
import { inForce } from './holds.ts';
import type { Parts } from './parts.ts';
import { findAutomation } from './rows.ts';

const DAY_MS = 24 * 60 * 60_000;
const KEY = 'away_line';
const CAUSES = 3;

interface Line {
  text: string;
  labels: Labels;
}

/**
 * The owner is back after a day or more (rule 58): one line of what went on without them, from what was billed. It stands on
 * the morning card when that comes within the hour, else it is told at once. Without a request to a model there is none.
 */
export function ownerBack(p: Parts, t: Tx, from: number): void {
  const now = p.clock.now();
  const line = lineOf(p, t, from, now);
  if (line === null) return;
  if (isMorningNear(p, t))
    t.prepare('INSERT OR REPLACE INTO meta (key, value, created_at) VALUES (?, ?, ?)').run([
      ...[KEY, JSON.stringify(line), now],
    ]);
  else putNotice(t, { code: 'away_report', text: line.text, actions: ['ack'], labels: line.labels });
}

function lineOf(p: Parts, r: Reader, from: number, to: number): Line | null {
  const rows = r
    .prepare(
      `SELECT o.bot, o.automation AS slug, o.source, ${awayAudience} AS audience,
              count(DISTINCT u.run_id) AS runs, sum(u.cost_micro) AS cost
       FROM usage u JOIN runs r ON r.id = u.run_id JOIN runs a ON a.id = r.root_id ${ORIGIN}
       WHERE u.created_at > ? AND u.created_at < ? GROUP BY 1, 2, 3, 4 ORDER BY cost DESC, runs DESC`,
    )
    .all([null, null, from, to])
    // Every device reads the line. What a private talk had asked for is not in it, by name, by number or by cost.
    .filter((x) => x['audience'] !== 'private' && x['audience'] !== 'current_private');
  if (rows.length === 0) return null;
  let labels = NONE;
  const named = rows.slice(0, CAUSES).map((x) => {
    const id = { bot: String(x['bot']), slug: String(x['slug'] ?? '') };
    let name = 'what you had asked for';
    if (x['audience'] === 'current') {
      const s = findAutomation(r, id);
      if (s !== null) labels = unionLabels(labels, s.labels);
      name = `“${inForce(p, r, id)?.name ?? id.slug}”`;
    } else if (x['audience'] === 'removed') name = `“${id.slug}”`;
    return `${name} (${dollars(Number(x['cost']))})`;
  });
  const total = (key: string): number => rows.reduce((sum, x) => sum + Number(x[key]), 0);
  const days = Math.floor((to - from) / DAY_MS);
  const runs = total('runs');
  return {
    text:
      `You were away for ${days === 1 ? 'a day' : `${days} days`}. Meanwhile a model worked in ${runs} ` +
      `${runs === 1 ? 'run' : 'runs'}, for ${dollars(total('cost'))}. Most of it: ${named.join(', ')}.`,
    labels,
  };
}

const waiting = (r: Reader): Line | null => JSON.parse(meta(r, KEY) ?? 'null') as Line | null;
/** The line that waits for the morning card. */
export function awayItem(r: Reader): { item: DigestItem; labels: Labels } | null {
  const line = waiting(r);
  if (line === null) return null;
  return {
    labels: line.labels,
    item: {
      ...{ id: 'away', title: 'While you were away', summary: line.text },
      ...{ source: { kind: 'xinu', ref: 'usage' }, asksOwner: false, actions: [] },
    },
  };
}
export const awayTold = (t: Tx): void => void t.prepare('DELETE FROM meta WHERE key = ?').run([KEY]);
