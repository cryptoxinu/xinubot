import type { GitHubWatch } from './watcher.ts';

const DAY_MS = 86_400_000;
/** What a repository is told for: it is not there, not seen whole, something in it was passed over, or it waits. */
export type GitHubNews = Record<'gone' | 'behind' | 'unsure' | 'lost' | 'outside', readonly string[]>;
type Kind = keyof GitHubNews;

const KINDS: readonly Kind[] = ['gone', 'behind', 'unsure', 'lost', 'outside'];
/** So long after it ended a thing is not told again. A stranger can ask at any time, and is told of once a day. */
const QUIET_MS: Readonly<Record<Kind, number>> = {
  ...{ gone: 7 * DAY_MS, behind: 7 * DAY_MS, unsure: 7 * DAY_MS, lost: 7 * DAY_MS, outside: DAY_MS },
};
const WORDS: Readonly<Record<Kind, (repos: string) => string>> = {
  gone: (repos) =>
    `GitHub does not show ${repos} to this connection. Xinu Bot asks again once a day. If it is still there, see whether its token may read it.`,
  behind: (repos) =>
    `For a day Xinu Bot has not seen everything that is on the lists of ${repos}. What is new there may come late, and an older check that fails again may be missed.`,
  unsure: (repos) =>
    `Something in ${repos} may have been missed: GitHub did not show whether a failed check or a review was new.`,
  lost: (repos) =>
    `More is open in ${repos} than Xinu Bot can remember. An older check that fails again, or a review that you are asked for again, may be missed.`,
  outside: (repos) => `A review from outside waits in ${repos}.`,
};
/**
 * By kind and the place of the repository among the signed ones: when a thing that was told last stood, and when a
 * review from outside was last told.
 */
export type GitHubTold = Record<string, number>;
/** The most that this takes of the saved position, for each repository. */
export const TOLD_BYTES = KINDS.length * 20;

const NAMED = 3;
function listOf(repos: readonly string[]): string {
  const more = repos.length - NAMED;
  const named = repos.slice(0, more === 1 ? NAMED + 1 : NAMED);
  if (more > 1) return `${named.join(', ')} and ${more} more`;
  const last = named.pop() ?? '';
  return named.length === 0 ? last : `${named.join(', ')} and ${last}`;
}

/**
 * What the owner is told of a look. A thing that stands is said once, however long it stands. Only names from the
 * signed sheet are in it.
 */
export function githubTells(
  repos: GitHubWatch['repos'],
  news: GitHubNews,
  before: GitHubTold,
  now: number,
): { tells: string[]; told: GitHubTold } {
  const told: GitHubTold = {};
  const tells: string[] = [];
  const names = Object.keys(repos);
  for (const kind of KINDS) {
    const fresh: string[] = [];
    for (const [i, name] of names.entries()) {
      const key = `${kind.charAt(0)}${i}`;
      const last = before[key];
      const isQuiet = last !== undefined && now - last < QUIET_MS[kind];
      if (news[kind].includes(name)) {
        if (!isQuiet) fresh.push(name);
        told[key] = isQuiet && kind === 'outside' ? last : now;
      } else if (isQuiet) told[key] = last;
    }
    if (fresh.length > 0) tells.push(WORDS[kind](listOf(fresh)));
  }
  return { tells, told };
}
