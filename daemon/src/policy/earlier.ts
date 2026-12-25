import type { Json, SignedEarlier } from '@xinu/proto';
import { parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import { type Reader, epochOf, meta } from '../engine/rows.ts';
import type { Row } from '../store/index.ts';
import { heardFrom, hostRule } from './host-view.ts';

export const SIGNS_RULES = ['policy', 'limit', 'proposal', 'approval'] as const;
export type SignedBody = ReturnType<typeof parseSignedBody<(typeof SIGNS_RULES)[number]>>;
/**
 * The body of a limit names no version of the policy, and no two are signed at one time. What a bot begins with comes
 * before every change of it.
 */
export const revisionOf = (b: SignedBody): number =>
  b.kind === 'limit' ? b.expiresAt : b.kind === 'policy' ? b.policyVersion + 1 : 0;

export const policyVersion = (r: Reader): number => Number(meta(r, 'policy_version') ?? 0);

/** The digest of the body that a row keeps, as Xinu Host works it out; null when there is none to read. */
export function digestIn(signature: unknown): string | null {
  try {
    const { body } = JSON.parse(String(signature)) as { body?: Json };
    return typeof body === 'string' ? sha256Hex(body) : null;
  } catch {
    return null;
  }
}
/** The proposal whose signature a row keeps, or null. */
export function proposalIn(signature: unknown): string | null {
  try {
    const body = parseSignedBody((JSON.parse(String(signature)) as { body: string }).body, ['proposal']);
    return body.proposalId;
  } catch {
    return null;
  }
}
/** Whether Xinu Host has said of this very signature that it is the newest of its rule. */
export function isTold(r: Reader, kind: string, key: string, signature: unknown): boolean {
  const rule = hostRule(r, kind, key);
  return rule?.told === true && rule.closed === null && rule.digest === digestIn(signature);
}

/** The key under which everything that was signed for a bot is closed at once. */
export const allOf = (bot: string): string => `${bot}.*`;

/** So many bodies are named at once. */
const MOST = 64;
const DIGEST = /^[0-9a-f]{64}$/;
/** What a row says was signed earlier. Null when it says nothing that anybody could have written there. */
export function earlierIn(kept: Json | undefined): SignedEarlier | null {
  const { epoch, revision, bodies } = (kept ?? {}) as Partial<Record<keyof SignedEarlier, Json>>;
  const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
  if (!isCount(epoch) || !isCount(revision) || !Array.isArray(bodies)) return null;
  return {
    ...{ epoch, revision },
    bodies: bodies.filter((x): x is string => typeof x === 'string' && DIGEST.test(x)).slice(-MOST),
  };
}

/**
 * All that the owner has signed up to now for one rule, or for all of a bot, with nothing of what it says. Xinu Host may
 * not have taken some of it: it did not answer, or it did not know the key. When it hears of that later, from a row that
 * was put back, it knows by this that something came after it. `rows`: the signed ones and the words of what was closed.
 */
export function earlierOf(r: Reader, kind: string, rows: readonly Row[]): SignedEarlier {
  const epoch = epochOf(r);
  const bodies = new Set<string>();
  /** What names a version is held by the number too, so of these the names go first when there are too many. */
  const versioned = new Set<string>();
  const version = kind === 'limit' ? 0 : policyVersion(r);
  let revision = Number.isSafeInteger(version) ? version : 0;
  const add = (e: SignedEarlier | null): void => {
    if (e === null) return;
    e.bodies.forEach((x) => bodies.add(x));
    if (e.epoch === epoch) revision = Math.max(revision, e.revision);
  };
  for (const { value, signature } of rows)
    try {
      if (typeof signature !== 'string') {
        add(earlierIn(JSON.parse(String(value)) as Json));
        continue;
      }
      const kept = JSON.parse(signature) as { body: string; earlier?: Json };
      add(earlierIn(kept.earlier));
      const body = parseSignedBody(kept.body, SIGNS_RULES);
      (body.kind === 'policy' || body.kind === 'limit' ? versioned : bodies).add(sha256Hex(kept.body));
      add({ epoch: body.epoch, revision: revisionOf(body), bodies: [] });
    } catch {
      // Nobody signed this one so.
    }
  return { epoch, revision, bodies: [...new Set([...versioned, ...bodies])].slice(-MOST) };
}

/** What the next signature of this rule keeps of those before it. Undefined when Xinu Host has heard of them all. */
export function untoldBefore(r: Reader, kind: string, key: string): SignedEarlier | undefined {
  if (kind === 'limit' || heardFrom(r) === 'nobody') return undefined;
  const rows = r
    .prepare(
      `SELECT value, signature, state FROM policy_items
       WHERE kind = ? AND (key = ? OR kind = 'bot_permission' AND key = ?) ORDER BY rowid`,
    )
    .all([kind, key, allOf(key.split('.', 1)[0] ?? '')]);
  // Of a closing that still waits too, which may be told after this: by its number this one lies behind it.
  return rows.some(({ signature, state }) =>
    signature === null ? state === 'pending' : !isTold(r, kind, key, signature),
  )
    ? earlierOf(r, kind, rows)
    : undefined;
}
