import { during } from '../../connections/calls.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import { findRow, gone, rowOf, signInOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { Http } from '../../web/http.ts';
import { GitHubClient } from './client.ts';
import { GITHUB_NOTICES, githubOwnerOf } from './descriptor.ts';
import type { GitHubEventWatch, GitHubParams, GitHubSourceParts } from './source.ts';
import type { GitHubWatch } from './watcher.ts';

interface Parts {
  clock: Clock;
  http: Pick<Http, 'ask'>;
  store: () => Pick<Store, 'readTx'>;
  connections: () => Pick<Connections, 'use' | 'reportFailure'>;
  /** What the owner signed for this exact watch, as it stands now. Null: nothing that is in force. */
  approved(r: Reader, w: GitHubEventWatch): GitHubWatch | null;
}

function refuse(): never {
  throw new XinuError(
    'policy_blocked',
    'the GitHub notices account or repositories do not match the approval',
  );
}

function repositories(names: readonly string[], approved: GitHubWatch['repos']): GitHubWatch['repos'] {
  if (!names.length || names.length !== Object.keys(approved).length) refuse();
  const repos: Record<string, GitHubWatch['repos'][string]> = {};
  const ids = new Set<number>();
  for (const name of names) {
    const repo = approved[name];
    if (
      !Object.hasOwn(approved, name) ||
      !repo ||
      !Number.isSafeInteger(repo.id) ||
      repo.id < 1 ||
      ids.has(repo.id)
    )
      refuse();
    const { id, defaultBranch } = repo;
    if (typeof defaultBranch !== 'string' || !defaultBranch.length || defaultBranch.length > 1024) refuse();
    ids.add(id);
    repos[name] = { id, defaultBranch };
  }
  return repos;
}

/** Whether the signed watch is of this account and place, and of just these events and checks. */
const covers = (
  { account, space, owner, what, everyonesChecks }: GitHubWatch,
  params: GitHubParams,
  here: string,
  ownerId: number,
): boolean =>
  account === params.account &&
  space === here &&
  owner.id === ownerId &&
  everyonesChecks === params.everyonesChecks &&
  what.length === params.what.length &&
  what.every((event) => params.what.includes(event));

/** A restore or a switch can leave the same slot number in force for a different sign-in. */
function currentSlot(
  r: Reader,
  account: string,
  space: string,
  ownerId: number,
  signIn: string,
): number | undefined {
  const a = findRow(r, account);
  if (
    a?.space !== space ||
    a.paused ||
    a.state !== 'ok' ||
    a.kind !== GITHUB_NOTICES ||
    a.config['ownerId'] !== ownerId ||
    a.connection?.service !== GITHUB_NOTICES ||
    a.connection.suite !== undefined ||
    signInOf(r, a) !== signIn
  )
    return undefined;
  return a.connection.inForce;
}

/** Read the approval and the account together. Connections checks this sign-in again on each key read. */
export function githubAccess(p: Parts): GitHubSourceParts['account'] {
  const lent = (params: GitHubParams, w: GitHubEventWatch) =>
    p.store().readTx((r) => {
      const { space } = w;
      const a = rowOf(r, params.account);
      if (a.space !== space) return gone();
      const owner = githubOwnerOf(a);
      if (a.connection?.use !== undefined && a.connection.use !== 'read') refuse();
      const approved = p.approved(r, w);
      if (!approved || !covers(approved, params, space, owner.id)) refuse();
      return { owner, repos: repositories(params.repos, approved.repos), signIn: signInOf(r, a) };
    });
  return async (params, w, signal, use) => {
    signal.throwIfAborted();
    const { account } = params;
    const { space } = w;
    const { owner, repos, signIn } = lent(params, w);
    const client = new GitHubClient({ http: p.http, clock: p.clock, repos: Object.keys(repos) });
    return p.connections().use(
      account,
      space,
      async (c, underway) => {
        const loan = new AbortController();
        const end = AbortSignal.any([underway, loan.signal]);
        try {
          end.throwIfAborted();
          const result = await use({ owner, repos, client, credentials: during(end, c) });
          end.throwIfAborted();
          // Another version may have been signed, or this one held, while GitHub was answering.
          if (lent(params, w).signIn !== signIn) refuse();
          return result;
        } catch (error) {
          if (!end.aborted && error instanceof ConnectionError && error.reason === 'expired') {
            const slot = p.store().readTx((r) => currentSlot(r, account, space, owner.id, signIn));
            if (slot !== undefined) p.connections().reportFailure(account, 'expired', undefined, slot);
          }
          throw error;
        } finally {
          loan.abort();
        }
      },
      signal,
      signIn,
    );
  };
}
