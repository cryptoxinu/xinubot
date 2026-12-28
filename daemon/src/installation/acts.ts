import type { OperatorActLine } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import type { AuditLog } from '../policy/types.ts';
import type { Tx } from '../store/index.ts';

const SEEN = 'operator_acts_n';
const LINES = 'operator_acts';
/** So many are kept for the screen. The audit log has them all. */
const KEPT = 50;

const WORDS: Readonly<Record<OperatorActLine['kind'], string>> = {
  stopped: 'The person who runs this computer stopped your bot.',
  started: 'The person who runs this computer started your bot.',
  limits: 'The person who runs this computer changed the limits of your bot.',
  placed: 'The person who runs this computer placed a new version of your bot.',
  removing: 'The person who runs this computer is removing your bot.',
};

export const actsSeen = (r: Reader): number => Number(metaOf(r, SEEN) ?? 0);
export function actsIn(r: Reader, since = 0): OperatorActLine[] {
  const text = metaOf(r, LINES);
  return text === null ? [] : (JSON.parse(text) as OperatorActLine[]).filter((a) => a.n > since);
}

/**
 * One audit row and one notice for each act, in one transaction with the number of the last: a crash repeats none and
 * leaves none out. An act that has not taken effect yet comes with its next line, and holds up those after it.
 */
export function noteActs(
  t: Tx,
  given: readonly OperatorActLine[],
  o: { audit: AuditLog; tells: boolean; now: number },
): number {
  const before = actsSeen(t);
  const isDone = (a: OperatorActLine): boolean => a.appliedAt !== undefined || a.kind === 'removing';
  const ahead = given.filter((a) => a.n > before);
  const until = ahead.findIndex((a) => !isDone(a));
  const fresh = until < 0 ? ahead : ahead.slice(0, until);
  if (fresh.length === 0) return 0;
  for (const { n, kind, askedAt, appliedAt } of fresh) {
    const times = { askedAt, ...(appliedAt === undefined ? {} : { appliedAt }) };
    o.audit.append(t, { kind: `operator.${kind}`, body: { n, ...times } });
    if (o.tells) putNotice(t, { code: 'operator_act', text: WORDS[kind] });
  }
  putMeta(t, LINES, JSON.stringify([...actsIn(t), ...fresh].slice(-KEPT)), o.now);
  putMeta(t, SEEN, fresh.at(-1)?.n ?? before, o.now);
  return fresh.length;
}
