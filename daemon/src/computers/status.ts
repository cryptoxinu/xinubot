import type { ApprovalCard, ProgressCard } from '@xinu/proto';
import type { Tx } from '../store/index.ts';

type Reader = Pick<Tx, 'prepare'>;
export const NEXT = 120;
const TASK = 200;

/**
 * A line of the bot's as plain text: no link, no control and no way to look like one (rule 9). What is cut is marked.
 */
export function plainLine(text: string, most: number): string {
  const line = text
    // The words of a link stay, and where it leads goes.
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ')
    .replace(/\bwww\.\S+/gi, ' ')
    // What turns the direction of a text round, and what cannot be seen.
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .replace(/[*_`~#>|]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const signs = [...line];
  return signs.length <= most ? line : `${signs.slice(0, most - 1).join('')}…`;
}

/** What the run is there for, as the owner knows it: the name of its conversation. */
export function taskOf(r: Reader, runId: string): string | undefined {
  const row = r
    .prepare('SELECT t.title FROM runs r JOIN threads t ON t.id = r.thread_id WHERE r.id = ?')
    .get([runId]);
  const title = plainLine(String(row?.['title'] ?? ''), TASK);
  return title === '' ? undefined : title;
}

/** What waits for the owner's yes, or else the next line of the bot's own plan. */
export function nextOf(r: Reader, runId: string): string | undefined {
  const waiting = r
    .prepare(
      `SELECT body FROM cards WHERE run_id = ? AND kind = 'approval' AND state = 'open' ORDER BY rowid LIMIT 1`,
    )
    .get([runId]);
  if (waiting !== undefined) {
    const { summary } = JSON.parse(String(waiting['body'])) as ApprovalCard;
    return plainLine(summary, NEXT) || undefined;
  }
  const plan = r
    .prepare(`SELECT body FROM cards WHERE run_id = ? AND kind = 'progress' ORDER BY rowid DESC LIMIT 1`)
    .get([runId]);
  if (plan === undefined) return undefined;
  const { steps } = JSON.parse(String(plan['body'])) as ProgressCard;
  const next = steps.find((s) => s.state === 'todo' || s.state === 'waiting');
  return next === undefined ? undefined : plainLine(next.label, NEXT) || undefined;
}
