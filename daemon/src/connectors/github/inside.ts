import type { GitHubRun } from './client.ts';

/**
 * What only somebody who may write to the repository can cause: to push, to put into the merge queue, to release and to
 * start by hand or by a call need that, and the timetable stands in the repository. A comment, an issue, a review, a pull
 * request of a stranger or the end of another run start work on the default branch, too, and in a public repository
 * anybody can cause those. So this list is closed, and an event that is not known here is from outside.
 */
const BY_WRITERS: ReadonlySet<string> = new Set([
  ...['push', 'schedule', 'merge_group', 'release', 'workflow_dispatch', 'repository_dispatch'],
]);
/** From a branch of the repository itself, which only somebody inside can offer. */
const BY_INSIDERS: ReadonlySet<string> = new Set([...BY_WRITERS, 'pull_request']);

/**
 * Whether a failed run is one that the owner asked to hear of. The look and the confirmation judge it alike. The branch of
 * a release is its tag, so one of a colleague needs the choice of everybody's checks.
 */
export function isWatched(
  { headRepoId, actorId, branch, event }: Pick<GitHubRun, 'headRepoId' | 'actorId' | 'branch' | 'event'>,
  o: { repo: { id: number; defaultBranch: string }; owner: number; isEveryones: boolean },
): boolean {
  if (headRepoId !== o.repo.id) return false;
  if (actorId === o.owner) return true;
  return o.isEveryones ? BY_INSIDERS.has(event) : BY_WRITERS.has(event) && branch === o.repo.defaultBranch;
}

/** Whether a green run may take back a failed one of the same workflow and branch. One that a stranger caused may not. */
export const mayRecover = (
  green: Pick<GitHubRun, 'actorId' | 'event'>,
  failed: Pick<GitHubRun, 'actorId'>,
): boolean => BY_INSIDERS.has(green.event) || (green.actorId !== null && green.actorId === failed.actorId);
