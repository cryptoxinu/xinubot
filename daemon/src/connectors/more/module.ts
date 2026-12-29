import { join } from 'node:path';
import { registerConnection } from '../../connections/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import { Http } from '../../web/http.ts';
import { chromeTab, TabBridge } from './chrome.ts';
import { notices } from './issues.ts';
import { localApp } from './mac.ts';
import { MORE } from './open.ts';
import { issueSource } from './source.ts';
import { bring } from './tool.ts';
import { trello } from './trello.ts';

export function moreConnections(temp: string, ca?: string): DaemonModule {
  const tab = MORE.chrome ? new TabBridge() : null;
  return {
    name: 'more-connections',
    core: false,
    requires: ['redactor', 'policy', 'toolRegistry'],
    wants: ['connections', 'guardedDialer', 'triggerHost'],
    wire(h) {
      const http = new Http({ clock: h.clock, dialer: () => h.port('guardedDialer'), ...(ca ? { ca } : {}) });
      for (const name of ['linear', 'sentry'] as const)
        if (MORE[name]) {
          registerConnection(notices(http, name));
          registerTriggerSource(`registered:${name}`, issueSource(h, http, name));
        }
      if (MORE.trello) bring(h, trello(http));
      if (MORE.bear) bring(h, localApp('bear'));
      if (MORE.things) bring(h, localApp('things'));
      if (tab) bring(h, chromeTab(tab));
    },
    async work(h) {
      if (tab) await tab.listen(join(temp, 'chrome.sock'), h.clock);
    },
    stop() {
      tab?.stop();
      return Promise.resolve();
    },
  };
}
