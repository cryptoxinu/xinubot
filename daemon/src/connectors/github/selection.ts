import { gone, rowOf, signInOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import { NOTICE_RUNS, isNoticeRuns } from '../../scheduler/automation.ts';
import type { Store } from '../../store/index.ts';
import type { Http } from '../../web/http.ts';
import { GitHubClient } from './client.ts';
import { githubOwnerOf } from './descriptor.ts';
import type { GitHubParams } from './source.ts';

/** What is signed beside the names: the owner, and which repositories and branches the names stood for. */
export type GitHubSelection = {
  ownerId: number;
  repos: Record<string, { id: number; defaultBranch: string }>;
  /** So many runs of a model at most in a day of the owner. */
  maxRunsPerDay: number;
  /** Also failed checks that others have started on their own branches of the same repository. Left out: no. */
  everyonesChecks?: true;
};
/** What the owner may say beside the names. Left out, it is as usual. */
export type GitHubChoices = Partial<Pick<GitHubSelection, 'maxRunsPerDay' | 'everyonesChecks'>>;

export interface GitHubSelectionParts {
  clock: Clock;
  http: Pick<Http, 'ask'>;
  store: () => Pick<Store, 'readTx'>;
  connections: () => Pick<Connections, 'use'>;
}

function invalid(): never {
  throw new XinuError('invalid_argument', 'choose the GitHub notices account and repositories again', {
    field: 'trigger.source.params',
  });
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid();
  const proto: unknown = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) invalid();
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !field?.enumerable || !('value' in field)) invalid();
  }
  return value as Record<string, unknown>;
}

function id(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid();
  return value;
}

function namesOf(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 20) invalid();
  const names: string[] = [];
  const seen = new Set<string>();
  for (const name of value) {
    if (typeof name !== 'string' || !/^[\w-]{1,39}\/[\w.-]{1,100}$/.test(name) || /\/\.+$/.test(name))
      invalid();
    if (seen.has(name.toLowerCase())) invalid();
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names;
}

/** Parse the signed data only. A proposal must resolve its own selection from the connection. */
export function githubSelection(value: unknown): GitHubSelection {
  const data = record(value);
  const { maxRunsPerDay } = data;
  // One form alone for each meaning, as it is this form that is signed.
  const hasChecks = Object.hasOwn(data, 'everyonesChecks');
  if (hasChecks && data['everyonesChecks'] !== true) invalid();
  if (Object.keys(data).length !== (hasChecks ? 4 : 3) || !isNoticeRuns(maxRunsPerDay)) invalid();
  const ownerId = id(data['ownerId']);
  const entries = record(data['repos']);
  const repos: GitHubSelection['repos'] = {};
  const ids = new Set<number>();
  for (const name of namesOf(Object.keys(entries))) {
    const repo = record(entries[name]);
    const repoId = id(repo['id']);
    const branch = repo['defaultBranch'];
    if (
      Object.keys(repo).length !== 2 ||
      ids.has(repoId) ||
      typeof branch !== 'string' ||
      !branch.length ||
      branch.length > 1024 ||
      // The digest that is signed takes no half of a surrogate pair.
      !branch.isWellFormed()
    )
      invalid();
    ids.add(repoId);
    repos[name] = { id: repoId, defaultBranch: branch };
  }
  return { ownerId, repos, maxRunsPerDay, ...(hasChecks ? { everyonesChecks: true } : {}) };
}

function current(r: Reader, account: string, space: string) {
  const a = rowOf(r, account);
  if (a.space !== space) return gone();
  const owner = githubOwnerOf(a);
  if (a.paused || a.state !== 'ok' || (a.connection?.use !== undefined && a.connection.use !== 'read'))
    throw new XinuError('policy_blocked', 'choose an active read-only GitHub notices account');
  return { ownerId: owner.id, signIn: signInOf(r, a) };
}

/** Resolve outside the transaction. Call recheck in the transaction that accepts the selection. */
export async function prepareGitHubSelection(
  p: GitHubSelectionParts,
  params: GitHubParams,
  space: string,
  signal: AbortSignal,
  { maxRunsPerDay = NOTICE_RUNS.usual, everyonesChecks }: GitHubChoices = {},
): Promise<{ selection: GitHubSelection; recheck: (r: Reader) => void }> {
  signal.throwIfAborted();
  if (Object.keys(record(params)).some((key) => !['account', 'repos', 'what'].includes(key))) invalid();
  const { account } = params;
  if (typeof account !== 'string' || !account.trim() || account.length > 64) invalid();
  const names = namesOf(params.repos);
  const { ownerId, signIn } = p.store().readTx((r) => current(r, account, space));
  function recheck(r: Reader): void {
    const now = current(r, account, space);
    if (now.ownerId !== ownerId || now.signIn !== signIn)
      throw new XinuError('superseded', 'the GitHub notices account changed');
  }
  const client = new GitHubClient({ http: p.http, clock: p.clock, repos: names });
  const selection = await p.connections().use(
    account,
    space,
    async (credentials, underway) => {
      const repos: GitHubSelection['repos'] = {};
      for (const name of names) {
        underway.throwIfAborted();
        repos[name] = await client.repository(credentials, name);
      }
      underway.throwIfAborted();
      return githubSelection({
        ...{ ownerId, repos, maxRunsPerDay },
        ...(everyonesChecks === undefined ? {} : { everyonesChecks }),
      });
    },
    signal,
    signIn,
  );
  signal.throwIfAborted();
  p.store().readTx(recheck);
  return { selection, recheck };
}
