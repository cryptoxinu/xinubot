import { join } from 'node:path';
import { registerConnection } from '../../connections/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { registerTriggerSource } from '../../scheduler/triggers/port.ts';
import { Http } from '../../web/http.ts';
import { masker } from '../shared/mask.ts';
import { chromeTab, TabBridge } from './chrome.ts';
import { notices } from './issues.ts';
import { localApp, type Ask } from './mac.ts';
import { MORE } from './open.ts';
import { retryAt } from './recovery.ts';
import { issueSource } from './source.ts';
import { bring } from './tool.ts';
import { trello } from './trello.ts';

export function moreConnections(temp: string, ca?: string, ask?: Ask): DaemonModule {
  let tab: TabBridge | undefined;
  return {
    name: 'more-connections',
    core: false,
    requires: ['redactor', 'policy', 'toolRegistry'],
    wants: ['connections', 'guardedDialer', 'triggerHost'],
    wire(h) {
      const http = new Http({ clock: h.clock, dialer: () => h.port('guardedDialer'), ...(ca ? { ca } : {}) });
      for (const name of ['linear', 'sentry'] as const)
        if (MORE[name]) {
          registerConnection({
            ...notices(http, name),
            deferQuiet: (account) => h.store.readTx((r) => retryAt(r, name, account, h.clock.now()) !== null),
          });
          registerTriggerSource(`registered:${name}`, issueSource(h, http, name));
        }
      if (MORE.trello)
        bring(
          h,
          trello(http, () => h.store),
        );
      if (MORE.bear) bring(h, localApp('bear', ask));
      if (MORE.things) bring(h, localApp('things', ask));
      if (MORE.chrome) {
        tab = new TabBridge((text) => masker(h.port('redactor'))(text).text);
        bring(h, chromeTab(tab));
      }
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
