import type { ErrorCode, Json } from '@xinu/proto';
import { systemClock } from '../../clock.ts';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { GitHubClient } from './client.ts';
import { type GitHubWatch, githubReviewStatus } from './watcher.ts';

export type GitHubConfirmationClient = Pick<GitHubClient, 'review' | 'failedRun' | 'hasLaterSuccess'>;

type Firing = { owner: number; repo: number; id: number } & (
  { kind: 'review'; number: number; request: number; previous: number } | { kind: 'run'; attempt: number }
);

/** The account itself may contain colons. Match the exact keys of githubLook. */
function firingOf(account: string, key: string): Firing | null {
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
): Promise<boolean | 'unknown'> {
  const { owner, repos } = watch;
  const place = Object.entries(repos).find(([, repo]) => repo.id === firing.repo);
  if (!place) return false;
  const [name, repo] = place;
  const { id } = firing;
  if (firing.kind === 'review') {
    const status = generation(position, watch.account, firing);
    if (status === 'stale') return false;
    if (status === 'unknown') return 'unknown';
    const review = await client.review(c, name, firing.number, owner.id);
    const stands = review !== null && review.id === id && review.number === firing.number && review.insider;
    // GitHub can say that nothing is asked any more, but not which request it is that stands.
    return stands && status === 'unbound' ? 'unknown' : stands;
  }
  const run = await client.failedRun(c, name, id);
  if (
    !run ||
    run.id !== id ||
    run.attempt !== firing.attempt ||
    run.headRepoId !== repo.id ||
    (run.actorId !== owner.id && run.branch !== repo.defaultBranch)
  )
    return false;
  return !(await client.hasLaterSuccess(c, name, run));
}

/**
 * A read of one resource that says nothing about the account: it is missing, refused (such as 451), unreadable or too
 * large. Sign-in, access, rate limit and transport errors have codes of their own.
 */
const ONE_RESOURCE: readonly ErrorCode[] = ['not_found', 'provider_error', 'unsupported'];

/** The scheduler drops the whole answer after 30 seconds. What was confirmed is handed over well before. */
const BUDGET_MS = 20_000;
const outOfTime = (): XinuError =>
  new XinuError('timeout', 'GitHub took too long to confirm all of it', { reason: 'timeout' });

/**
 * Such a resource can wait on its own, and so can what was not reached in time. Any other error stops the
 * entire confirmation.
 */
export async function githubConfirm(
  client: GitHubConfirmationClient,
  c: Credentials,
  watch: GitHubWatch,
  keys: readonly string[],
  position: Json,
  clock: Clock = systemClock,
): Promise<StillTrue> {
  const kept: string[] = [];
  const later: string[] = [];
  let failure: XinuError | undefined;
  const over = new AbortController();
  const late = Promise.withResolvers<'late'>();
  const timer = clock.setTimer(BUDGET_MS, () => {
    over.abort();
    late.resolve('late');
  });
  // The read under way ends with the loan of the account. Until then its answer must not begin another one.
  const lent: Credentials = {
    ...c,
    entry(name) {
      if (over.signal.aborted) throw outOfTime();
      return c.entry(name);
    },
  };
  try {
    for (const key of keys) {
      c.signal?.throwIfAborted();
      const firing = firingOf(watch.account, key);
      if (!firing || firing.owner !== watch.owner.id) continue;
      if (!watch.what.includes(firing.kind === 'review' ? 'review_asked' : 'check_failed')) continue;
      try {
        const answer = over.signal.aborted
          ? 'late'
          : await Promise.race([stillAsked(client, lent, watch, firing, position), late.promise]);
        if (answer === 'late') {
          failure ??= outOfTime();
          later.push(key);
        } else if (answer === 'unknown') {
          // A large look can commit firings before its position, and a new arming forgets which request fired.
          failure ??= new XinuError('tool_failed', 'the GitHub review request could not be confirmed yet');
          later.push(key);
        } else if (answer) kept.push(key);
      } catch (error) {
        if (!(error instanceof XinuError) || !ONE_RESOURCE.includes(error.code)) throw error;
        // An account that is gone says `not_found` as well. Its key is looked up again, which throws then.
        c.entry('token');
        failure ??= error;
        later.push(key);
      }
    }
  } finally {
    timer.cancel();
  }
  c.signal?.throwIfAborted();
  // With no confirmed work the scheduler treats an empty result as gone, even with later keys.
  if (!kept.length && failure) throw failure;
  return later.length ? { keys: kept, later } : { keys: kept };
}
