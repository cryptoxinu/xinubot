import { registerConnection, registerGuide } from '../../connections/registry.ts';
import type { DaemonModule } from '../../host.ts';
import { registerFacts } from '../../policy/index.ts';
import type { Store } from '../../store/index.ts';
import { X_TOOL, xTool } from '../../tools/x/index.ts';
import { registerAccountTool } from '../../web/accounts.ts';
import { Http } from '../../web/http.ts';
import { masker } from '../shared/mask.ts';
import { XApi } from './api.ts';
import { xDescriptor, xGuide } from './descriptor.ts';
import { X, XConnector } from './index.ts';
import { Meter } from './meter.ts';
import { noteXPrices } from './prices.ts';

export interface XPort {
  connector: XConnector;
  meter: Meter;
}
declare module '../../host.ts' {
  interface PortMap {
    x: XPort;
  }
}

/** The owner's own account at X (L44). It asks X for nothing until the owner has signed in there. */
export function xModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}): DaemonModule {
  return {
    name: X,
    core: false,
    requires: ['connections', 'policy', 'toolRegistry', 'guardedDialer', 'redactor', 'budget', 'prices'],
    wire(h) {
      const { clock } = h;
      const store = (): Store => h.store;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const meter = new Meter({ prices: () => h.port('prices'), budget: () => h.port('budget') });
      const api = new XApi({ http, clock, meter });
      const connections = () => h.port('connections');
      const connector = new XConnector({ clock, store, connections, api });
      registerGuide(xGuide);
      registerConnection(xDescriptor({ api: () => api, ask: () => connections().ask }));

      const mask = (text: string) => masker(h.port('redactor'))(text);
      const tool = xTool({ store, x: connector, mask });
      h.extend('toolRegistry', (r) => r.register(tool));
      registerFacts(X_TOOL, '*', []);
      registerAccountTool(X, X_TOOL);
      h.provide('x', { connector, meter });
    },
    work(h) {
      noteXPrices(h.store, h.clock);
      return Promise.resolve();
    },
  };
}
