import type { ErrorCode, Json } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { GitHubClient, GitHubReads } from './client.ts';
import type { Open, Withdrawn } from './watcher-state.ts';
import { type GitHubWatch, githubReviewStatus } from './watcher.ts';

export type GitHubConfirmationClient = Pick<GitHubClient, 'review' | 'failedRun' | 'hasLaterSuccess'>;

type Firing = { owner: number; repo: number; id: number } & (
  { kind: 'review'; number: number; request: number; previous: number } | { kind: 'run'; attempt: number }
);

/** The account itself may contain colons. Match the exact keys of githubLook. */
export function firingOf(account: string, key: string): Firing | null {
  const prefix = `github:${account}:`;
  if (!key.startsWith(prefix)) return null;
  const [ownerId, repoId, kind, ...fields] = key.slice(prefix.length).split(':');
  const values = [ownerId, repoId, ...fields];
  if (!values.every((v) => v !== undefined && /^(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v))))
    return null;
  const [owner, repo, id, n, request, previous] = values.map(Number);
  if (!owner || !repo || !id || !n) return null;
  if (kind === 'review' && fields.length === 4 && request && previous !== undefined)
    return { owner, repo, kind, id, number: n, request, previous };
  if (kind === 'run' && fields.length === 2) return { owner, repo, kind, id, attempt: n };
  return null;
}

/** The requests among these keys. */
export function githubOpen(account: string, keys: readonly string[]): Open {
  const open = new Map<number, Set<number>>();
  for (const key of keys) {
    const firing = firingOf(account, key);
    if (firing?.kind === 'review') open.set(firing.repo, (open.get(firing.repo) ?? new Set()).add(firing.id));
  }
  return open;
}

function generation(position: Json, account: string, f: Firing) {
  return f.kind === 'run'
    ? 'current'
    : githubReviewStatus(position, account, f.owner, f.repo, f.id, f.request, f.previous);
}

/** A poll may commit during the service call or while the work is running. */
export function githubRecheck(position: Json, account: string, keys: readonly string[]): StillTrue {
  const kept: string[] = [];
  let unknown = false;
  for (const key of keys) {
    const firing = firingOf(account, key);
    if (!firing) continue;
    const status = generation(position, account, firing);
    if (status === 'current') kept.push(key);
    if (status === 'unknown' || status === 'unbound') unknown = true;
  }
  return unknown ? { keys: kept, unknown: true } : { keys: kept };
}

/** Only the signed watch supplies a name for a request. */
async function stillAsked(
  client: GitHubConfirmationClient,
  c: Credentials,
  watch: GitHubWatch,
  firing: Firing,
  position: Json,
  reads: GitHubReads,
): Promise<boolean | 'unknown' | 'withdrawn' | 'unread'> {
  const { owner, repos } = watch;
  const place = Object.entries(repos).find(([, repo]) => repo.id === firing.repo);
  if (!place) return false;
  const [name, repo] = place;
  const { id } = firing;
  if (firing.kind === 'review') {
    const status = generation(position, watch.account, firing);
    if (status === 'stale') return false;
    if (status === 'unknown') return 'unknown';
    reads.left--;
    const review = await client.review(c, name, firing.number, owner.id);
    if (review === null) return 'withdrawn';
    const stands = review.id === id && review.number === firing.number && review.insider;
    // GitHub can say that nothing is asked any more, but not which request it is that stands.
    return stands && status === 'unbound' ? 'unknown' : stands;
  }
  reads.left--;
  const run = await client.failedRun(c, name, id);
  if (
    !run ||
    run.id !== id ||
    run.attempt !== firing.attempt ||
    run.headRepoId !== repo.id ||
    (watch.everyonesChecks !== true && run.actorId !== owner.id && run.branch !== repo.defaultBranch)
  )
    return false;
  const isGreen = await client.hasLaterSuccess(c, name, run, reads);
  return isGreen === null ? 'unread' : !isGreen;
}

/**
 * A read of one resource that says nothing about the account: it is missing, refused (such as 451), unreadable or too
 * large. Sign-in, access, rate limit and transport errors have codes of their own.
 */
const ONE_RESOURCE: readonly ErrorCode[] = ['not_found', 'provider_error', 'unsupported'];

/** The scheduler drops the whole answer after 30 seconds. What was confirmed is handed over well before. */
const BUDGET_MS = 20_000;
/** One that hangs leaves time for the others. The last one has all that is left, so a long list ends as well. */
const KEY_MS = 6000;

/** Of one confirmation, over all its firings. A busy workflow can take eleven for one of them. */
const MOST_READS = 40;

/** With which key the next confirmation of the same watch begins, when the time did not suffice for all of them. */
export interface GitHubTurn {
  next?: string;
}

/** `withdrawn`: requests that nobody makes any more, which the next look has to know. */
export type GitHubConfirmed = StillTrue & { withdrawn?: readonly Withdrawn[] };

/** One of each repository after another, so that a busy one leaves the others their share. */
export function fairly<T>(all: readonly T[], of: (x: T) => unknown): T[] {
  const piles = [...Map.groupBy(all, of).values()];
  const most = Math.max(0, ...piles.map((pile) => pile.length));
  return Array.from({ length: most }, (_, i) => piles.flatMap((pile) => pile.slice(i, i + 1))).flat();
}

/**
 * Such a resource can wait on its own, and so can what was not answered in time. Any other error stops the
 * entire confirmation.
 */
export async function githubConfirm(
  client: GitHubConfirmationClient,
  c: Credentials,
  watch: GitHubWatch,
  keys: readonly string[],
  position: Json,
  clock: Clock,
  turn: GitHubTurn = {},
): Promise<GitHubConfirmed> {
  const all = keys.flatMap((key) => {
    const firing = firingOf(watch.account, key);
    if (!firing || firing.owner !== watch.owner.id) return [];
    return watch.what.includes(firing.kind === 'review' ? 'review_asked' : 'check_failed')
      ? [{ key, firing }]
      : [];
  });
  const wanted = fairly(all, ({ firing }) => firing.repo);
  const first = Math.max(
    0,
    wanted.findIndex(({ key }) => key === turn.next),
  );
  const ring = [...wanted.slice(first), ...wanted.slice(0, first)];
  const kept = new Set<string>();
  const later = new Set<string>();
  let failure: XinuError | undefined;
  const wait = (key: string, why: XinuError): void => {
    failure ??= why;
    later.add(key);
  };
  const reads: GitHubReads = { left: MOST_READS };
  const withdrawn: Withdrawn[] = [];
  const end = clock.elapsed() + BUDGET_MS;
  let unreached: string | undefined;
  let afterSlow: string | undefined;
  for (const [i, { key, firing }] of ring.entries()) {
    c.signal?.throwIfAborted();
    const left = end - clock.elapsed();
    if (left <= 0 || reads.left <= 0) {
      unreached ??= key;
      wait(key, outOfTime());
      continue;
    }
    const next = ring[i + 1]?.key;
    const at = clock.now();
    try {
      const answer = await within(clock, next === undefined ? left : Math.min(left, KEY_MS), c, (lent) =>
        stillAsked(client, lent, watch, firing, position, reads),
      );
      if (answer === 'late') {
        afterSlow ??= next;
        wait(key, outOfTime());
      } else if (answer === 'unread') {
        unreached ??= key;
        wait(key, outOfTime());
      } else if (answer === 'withdrawn') {
        if (firing.kind === 'review')
          withdrawn.push({ repo: firing.repo, id: firing.id, request: firing.request, at });
      } else if (answer === 'unknown') {
        // A large look can commit firings before its position.
        wait(key, new XinuError('tool_failed', 'the GitHub review request could not be confirmed yet'));
      } else if (answer) kept.add(key);
    } catch (error) {
      if (!(error instanceof XinuError) || !ONE_RESOURCE.includes(error.code)) throw error;
      // An account that is gone says `not_found` as well. Its key is looked up again, which throws then.
      c.entry('token');
      wait(key, error);
    }
  }
  c.signal?.throwIfAborted();
  const begin = unreached ?? afterSlow;
  if (begin === undefined) delete turn.next;
  else turn.next = begin;
  // With no confirmed work the scheduler treats an empty result as gone, even with later keys.
  if (kept.size === 0 && failure && withdrawn.length === 0) throw failure;
  const those = (of: ReadonlySet<string>) => keys.filter((key) => of.has(key));
  return {
    keys: those(kept),
    ...(later.size > 0 ? { later: those(later) } : {}),
    ...(withdrawn.length > 0 ? { withdrawn } : {}),
  };
}

const outOfTime = (): XinuError =>
  new XinuError('timeout', 'GitHub took too long to confirm all of it', { reason: 'timeout' });

/** Its reads end with the time that it has, and with the loan of the account. */
async function within<T>(
  clock: Clock,
  ms: number,
  c: Credentials,
  read: (lent: Credentials) => Promise<T>,
): Promise<T | 'late'> {
  const over = new AbortController();
  const late = Promise.withResolvers<'late'>();
  const timer = clock.setTimer(ms, () => {
    // First, as a read that is ended fails.
    late.resolve('late');
    over.abort();
  });
  const signal = c.signal ? AbortSignal.any([c.signal, over.signal]) : over.signal;
  try {
    return await Promise.race([read({ ...c, signal }), late.promise]);
  } finally {
    timer.cancel();
  }
}
