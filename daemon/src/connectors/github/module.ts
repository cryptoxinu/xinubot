import { registerConnection } from '../../connections/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { Http } from '../../web/http.ts';
import { GitHubClient } from './client.ts';
import { githubNoticesDescriptor } from './descriptor.ts';

/** Left out of the production modules until the source and its restricted run are ready. */
export function githubNoticesModule(
  o: {
    enabled?: boolean;
    /** The in-memory transport of a test. */
    http?: Pick<Http, 'ask'>;
  } = {},
): DaemonModule {
  return {
    name: 'github-notices',
    core: false,
    requires: ['connections', 'guardedDialer'],
    wire(h) {
      if (o.enabled !== true) return;
      const { clock } = h;
      const http = o.http ?? new Http({ clock, dialer: () => h.port('guardedDialer') });
      registerConnection(githubNoticesDescriptor(new GitHubClient({ http, clock, repos: [] })));
    },
  };
}
