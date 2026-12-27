import { during } from '../../connections/calls.ts';
import { gone, rowOf, signInOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import type { Http } from '../../web/http.ts';
import { GitHubClient } from './client.ts';
import { githubOwnerOf } from './descriptor.ts';
import type { GitHubParams, GitHubSourceParts } from './source.ts';
import type { GitHubWatch } from './watcher.ts';

type Selection = Pick<GitHubWatch, 'account' | 'space' | 'owner' | 'repos'>;

interface Parts {
  clock: Clock;
  http: Pick<Http, 'ask'>;
  store: () => Pick<Store, 'readTx'>;
  connections: () => Pick<Connections, 'use'>;
  /** The signed selection for this request, never metadata supplied by the trigger. */
  approved(r: Reader, params: GitHubParams, space: string): Selection | null;
}

function refuse(): never {
  throw new XinuError(
    'policy_blocked',
    'the GitHub notices account or repositories do not match the approval',
  );
}

function repositories(names: readonly string[], approved: Selection['repos']): Selection['repos'] {
  if (!names.length || names.length !== Object.keys(approved).length) refuse();
  const repos: Record<string, Selection['repos'][string]> = {};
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

/** Read the approval and the account together. Connections checks this sign-in again on each key read. */
export function githubAccess(p: Parts): GitHubSourceParts['account'] {
  return async (params, space, signal, use) => {
    signal.throwIfAborted();
    const { account } = params;
    const { owner, repos, signIn } = p.store().readTx((r) => {
      const a = rowOf(r, account);
      if (a.space !== space) return gone();
      const owner = githubOwnerOf(a);
      if (a.connection?.use !== undefined && a.connection.use !== 'read') refuse();
      const approved = p.approved(r, params, space);
      if (
        !approved ||
        approved.account !== account ||
        approved.space !== space ||
        approved.owner.id !== owner.id
      )
        refuse();
      return { owner, repos: repositories(params.repos, approved.repos), signIn: signInOf(r, a) };
    });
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
          return result;
        } finally {
          loan.abort();
        }
      },
      signal,
      signIn,
    );
  };
}
