import type { Credentials } from '../../connections/types.ts';
import type { StillTrue } from '../../scheduler/registries.ts';
import type { GitHubClient } from './client.ts';
import type { GitHubWatch } from './watcher.ts';

export type GitHubConfirmationClient = Pick<GitHubClient, 'review' | 'failedRun' | 'hasLaterSuccess'>;

/** Match the exact keys of githubLook. Only the signed watch supplies a name for a request. */
async function stillAsked(
  client: GitHubConfirmationClient,
  c: Credentials,
  watch: GitHubWatch,
  key: string,
): Promise<boolean> {
  const { owner, account, repos, what } = watch;
  const prefix = `github:${account}:${owner.id}:`;
  if (!key.startsWith(prefix)) return false;
  const [repoId, kind, ...fields] = key.slice(prefix.length).split(':');
  const place = Object.entries(repos).find(([, repo]) => String(repo.id) === repoId);
  if (!place) return false;
  const [name, repo] = place;
  if (!fields.every((v) => /^(0|[1-9]\d*)$/.test(v) && Number.isSafeInteger(Number(v)))) return false;
  if (kind === 'review' && fields.length === 4 && what.includes('review_asked')) {
    const [id, number, request] = fields.map(Number);
    if (!id || !number || !request) return false;
    const review = await client.review(c, name, number, owner.id);
    return review !== null && review.id === id && review.number === number && review.insider;
  }
  if (kind !== 'run' || fields.length !== 2 || !what.includes('check_failed')) return false;
  const [id, attempt] = fields.map(Number);
  if (!id || !attempt) return false;
  const run = await client.failedRun(c, name, id);
  if (
    !run ||
    run.id !== id ||
    run.attempt !== attempt ||
    run.headRepoId !== repo.id ||
    (run.actorId !== owner.id && run.branch !== repo.defaultBranch)
  )
    return false;
  return !(await client.hasLaterSuccess(c, name, run));
}

/**
 * For TriggerSource.confirm, with the watch account's credentials and cancellation signal.
 * Let errors reach the scheduler for retry. Only a known stale key may be discarded.
 */
export async function githubConfirm(
  client: GitHubConfirmationClient,
  c: Credentials,
  watch: GitHubWatch,
  keys: readonly string[],
): Promise<StillTrue> {
  const kept: string[] = [];
  for (const key of keys) {
    if (await stillAsked(client, c, watch, key)) kept.push(key);
  }
  return { keys: kept };
}
