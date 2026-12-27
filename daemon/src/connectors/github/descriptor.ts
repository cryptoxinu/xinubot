import { ConnectionError } from '../../connections/oauth.ts';
import type { Account, ConnectionDescriptor, Credentials } from '../../connections/types.ts';
import { failed, healthOf } from '../shared/suite-part.ts';
import type { GitHubClient } from './client.ts';

export const GITHUB_NOTICES = 'github_notices';
const shown = (id: number): string => `GitHub user ${id}`;

/** Neither a server of the directory nor a part of a suite may lend this connection its credentials. */
function requireNotices(a: Account): void {
  if (
    a.kind !== GITHUB_NOTICES ||
    a.connection?.service !== GITHUB_NOTICES ||
    a.connection.suite !== undefined
  )
    throw new ConnectionError('not_supported');
}

/** Read from the same row as the sign-in that Connections.use will check. Never infer it from a label. */
export function githubOwnerOf(a: Account): { id: number } {
  requireNotices(a);
  const id = a.config['ownerId'];
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1 || (a.connection?.inForce ?? 0) < 1)
    throw new ConnectionError('key_missing');
  return { id };
}

export function githubNoticesDescriptor(client: Pick<GitHubClient, 'owner'>): ConnectionDescriptor {
  async function owner(a: Account, c: Credentials): Promise<number> {
    requireNotices(a);
    try {
      return (await client.owner(c)).id;
    } catch (e) {
      throw failed(e);
    }
  }

  return {
    ...{ id: GITHUB_NOTICES, accountKind: GITHUB_NOTICES, name: 'GitHub notices' },
    ...{ group: 'other', route: 'built_in', signIn: 'key', isUntried: true },
    aliases: ['Git Hub notices'],
    can: { reads: ['GitHub Actions runs and pull requests in the repositories you choose'], asks: [] },
    entries: [{ name: 'token', label: 'Fine-grained personal access token', secret: true }],
    keyPage:
      'https://github.com/settings/personal-access-tokens/new?name=Xinu%20Bot%20notices&actions=read&pull_requests=read',
    note: 'Choose the repositories to follow. Only GitHub Actions checks are covered. A classic token cannot give read-only access to private repositories.',
    removeBy: 'delete the fine-grained token in your GitHub developer settings.',
    mayUse: () => false,
    granted: (_a, _c, _scopes, use) => Promise.resolve(use === 'read' ? 'yes' : 'no'),
    async identity(a, c) {
      const id = await owner(a, c);
      return { service: GITHUB_NOTICES, principal: String(id), ownerId: id, shown: shown(id) };
    },
    async proof(a, c, identity) {
      requireNotices(a);
      const id =
        identity?.service === GITHUB_NOTICES && identity.ownerId !== undefined
          ? identity.ownerId
          : await owner(a, c);
      return { account: shown(id), item: 'GitHub confirmed your user ID.' };
    },
    health: (a, c) =>
      healthOf(async () => {
        const expected = githubOwnerOf(a);
        if ((await owner(a, c)) !== expected.id) throw new ConnectionError('key_rejected');
      }),
  };
}
