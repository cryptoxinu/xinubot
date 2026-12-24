import { createHash } from 'node:crypto';
import type { Reader } from '../engine/rows.ts';

/** The hash before the first row. */
export const GENESIS = '0'.repeat(64);
/** How many rows a start checks; `work` and a daily job check all of them (rule 22). */
export const CHECKED_AT_START = 5000;
const PAGE = 1000;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
/** The salt keeps a short body from being guessed from its digest after a purge. */
export const bodyDigest = (salt: string, body: string): string => sha256(`${salt}\n${body}`);
export const rowHash = (r: {
  prevHash: string;
  n: number;
  kind: string;
  at: number;
  bodyDigest: string;
}): string => sha256([r.prevHash, r.n, r.kind, r.at, r.bodyDigest].join('\n'));

export interface Head {
  n: number;
  hash: string;
}
export type Checked = { ok: true } | { ok: false; brokenAt: number };

/** The body that a purge leaves, or null for a row that has its own. */
export function purgedBy(body: string): string | null {
  const v = JSON.parse(body) as { purged?: unknown };
  return typeof v.purged === 'string' && Object.keys(v).length === 1 ? v.purged : null;
}

/**
 * Checks the chain from row `from` to its end: numbers without a gap, each hash over the one before it, each body
 * against its digest, and the last row against the head that was noted apart, which shows a tail cut off.
 */
export function checkChain(r: Reader, from: number, noted: Head | null): Checked {
  const start = Math.max(1, from);
  const before = r.prepare('SELECT hash FROM audit_log WHERE n = ?').get([start - 1]);
  let prevHash = start === 1 ? GENESIS : String(before?.['hash']);
  let n = start - 1;
  if (start > 1 && before === undefined) return { ok: false, brokenAt: start - 1 };
  const page = r.prepare('SELECT * FROM audit_log WHERE n > ? ORDER BY n LIMIT ?');
  for (;;) {
    const rows = page.all([n, PAGE]);
    for (const row of rows) {
      const [body, salt, digest] = [String(row['body']), String(row['salt']), String(row['body_digest'])];
      const at = Number(row['at']);
      const hash = rowHash({ prevHash, n: n + 1, kind: String(row['kind']), at, bodyDigest: digest });
      const whole = salt === '' ? purgedBy(body) !== null : bodyDigest(salt, body) === digest;
      if (row['n'] !== n + 1 || row['prev_hash'] !== prevHash || row['hash'] !== hash || !whole)
        return { ok: false, brokenAt: n + 1 };
      n += 1;
      prevHash = hash;
    }
    if (rows.length < PAGE) break;
  }
  if (noted !== null && (noted.n !== n || noted.hash !== prevHash))
    return { ok: false, brokenAt: Math.min(noted.n, n) + (noted.n === n ? 0 : 1) };
  return noted === null && n > 0 ? { ok: false, brokenAt: n } : { ok: true };
}
