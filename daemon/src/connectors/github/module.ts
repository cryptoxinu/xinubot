import { registerConnection } from '../../connections/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import { Http } from '../../web/http.ts';
import { masker } from '../shared/mask.ts';
import { githubAccess } from './access.ts';
import { githubApproval } from './approval.ts';
import { GitHubClient } from './client.ts';
import { githubConfirm } from './confirm.ts';
import { githubNoticesDescriptor } from './descriptor.ts';
import { GITHUB } from './open.ts';
import { githubRead } from './reader.ts';
import { prepareGitHubSelection } from './selection.ts';
import { githubSource } from './source.ts';

/** Failed checks and requested reviews in the repositories that the owner has signed for. `isOpen`: for a test. */
export function githubNoticesModule({
  isOpen = GITHUB.open,
  http: given,
  ca,
}: {
  isOpen?: boolean;
  /** The in-memory transport of a test. */
  http?: Pick<Http, 'ask'>;
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
} = {}): DaemonModule {
  return {
    name: 'github-notices',
    core: false,
    requires: ['redactor'],
    wants: ['connections', 'guardedDialer'],
    wire(h) {
      if (!isOpen) return;
      const { clock } = h;
      const http =
        given ??
        new Http({ clock, dialer: () => h.port('guardedDialer'), ...(ca === undefined ? {} : { ca }) });
      registerConnection(githubNoticesDescriptor(new GitHubClient({ http, clock, repos: [] })));
      const parts = { clock, http, store: () => h.store, connections: () => h.port('connections') };
      const source = githubSource({
        ...{ clock, store: () => h.store, confirm: githubConfirm },
        account: githubAccess({
          ...parts,
          approved: (r, w) => githubApproval(h.port('triggerHost').p, r, w),
        }),
        read: (client, c, watch, keys, ms) =>
          githubRead(client, c, watch, keys, ms, (text) => masker(h.port('redactor'))(text).text),
        select: (params, space, signal, choices) =>
          prepareGitHubSelection(parts, params, space, signal, choices),
      });
      registerTriggerSource('registered:github', source);
    },
  };
}
