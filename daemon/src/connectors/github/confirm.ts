import type { ErrorCode, Json } from '@xinu/proto';
import type { Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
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
    if (status === 'unknown') unknown = true;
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
    return review !== null && review.id === id && review.number === firing.number && review.insider;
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

/** Such a resource can wait on its own. Any other error stops the entire confirmation. */
export async function githubConfirm(
  client: GitHubConfirmationClient,
  c: Credentials,
  watch: GitHubWatch,
  keys: readonly string[],
  position: Json,
): Promise<StillTrue> {
  const kept: string[] = [];
  const later: string[] = [];
  let failure: XinuError | undefined;
  for (const key of keys) {
    c.signal?.throwIfAborted();
    const firing = firingOf(watch.account, key);
    if (!firing || firing.owner !== watch.owner.id) continue;
    if (!watch.what.includes(firing.kind === 'review' ? 'review_asked' : 'check_failed')) continue;
    try {
      const answer = await stillAsked(client, c, watch, firing, position);
      if (answer === 'unknown') {
        // Large looks can commit firings before they commit the new position.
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
  c.signal?.throwIfAborted();
  // With no confirmed work the scheduler treats an empty result as gone, even with later keys.
  if (!kept.length && failure) throw failure;
  return later.length ? { keys: kept, later } : { keys: kept };
}
