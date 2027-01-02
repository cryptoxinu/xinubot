import { registerSystemJob } from '../engine/module.ts';
import { mountAccounts } from '../gateway/routes/accounts.ts';
import type { DaemonModule } from '../host.ts';
import { idMaker } from '../ids.ts';
import { registerFacts } from '../policy/index.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { owedAccountHolds } from '../scheduler/holds-owed.ts';
import { Http } from '../web/http.ts';
import { Bundles } from './bundle.ts';
import { Calls } from './calls.ts';
import { namedOfConnections, withoutNames } from './disowned.ts';
import { connectionFaults } from './faults.ts';
import { Flow } from './flow.ts';
import { Guides } from './guides.ts';
import { Health } from './health.ts';
import { keyNames } from './key-names.ts';
import { TokenAddress } from './oauth.ts';
import { OpenServices } from './open-services.ts';
import { serviceAsker } from './outside.ts';
import { ClientDocument } from './client-metadata.ts';
import type { AccountHolds, Parts } from './parts.ts';
import { Pauses } from './pause.ts';
import { guardNames, refuseOrphans, registerConnectGuard, registerConnectionSource } from './registry.ts';
import { Removals } from './remove.ts';
import { Access } from './renewal.ts';
import { Connections } from './service.ts';
import { SITES, SiteAccounts, siteSource } from './sites.ts';
import { connectionsTool } from './tool.ts';
import { Views } from './views.ts';

declare module '../host.ts' {
  interface PortMap {
    connections: Connections;
    /** The public services that ask for no account, each with its switch (R-590). */
    openServices: OpenServices;
    /** L19a. */
    accountHolds: AccountHolds;
  }
}

/** The guard of the backup (L20a, L34). Until somebody registers it, no real account is let in. */
export const RESTORE_GUARD = 'restore';

/** Everything that this installation is connected to: signing in, keeping it alive, pausing and taking it away. */
export function connectionsModule(o: {
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
  /** A build in which only made-up accounts can be connected. */
  isTest: boolean;
  /** Only a test gives it: where our own document is published. */
  document?: string;
}): DaemonModule {
  let made: {
    clock: Clock;
    calls: Calls;
    flow: Flow;
    health: Health;
    removals: Removals;
    access: Access;
    port: Connections;
  } | null = null;
  return {
    name: 'connections',
    core: false,
    requires: ['helper', 'policy', 'toolRegistry', 'labels'],
    wants: ['guardedDialer'],
    wire(h) {
      const store = (): Store => h.store;
      const { clock } = h;
      const http = new Http({
        ...{ dialer: () => h.port('guardedDialer'), clock },
        ...(o.ca === undefined ? {} : { ca: o.ca }),
      });
      const ask = serviceAsker(http);
      const parts: Parts = {
        ...{ clock, store, ask, log: () => h.log, newId: idMaker(clock) },
        ...{ tokens: new TokenAddress({ ask, clock }), bundles: new Bundles(() => h.port('helper')) },
        ...{ signals: () => h.optional('signals'), grants: () => h.optional('grants') },
        ...{
          audit: () => h.optional('audit'),
          holds: () => h.optional('accountHolds') ?? owedAccountHolds(h.clock),
        },
        document: new ClientDocument(http, o.document),
      };
      const calls = new Calls(parts.log);
      const access = new Access(parts);
      const health = new Health(parts, access, calls);
      const removals = new Removals(parts, access, calls);
      const guides = new Guides(parts, access);
      const flow = new Flow(parts, { access, health, removals, guides });
      const pauses = new Pauses(parts, calls, health);
      health.onStopped = (t, id) => pauses.stopAfter(t, id);
      const views = new Views({
        ...{ attempts: flow.attempts, health, clock, bundles: parts.bundles },
        bots: (r) =>
          (h.optional('botList')?.list(r) ?? [])
            .filter((b) => b.state === 'active')
            .map(({ slug, spaces }) => ({ slug, spaces })),
        device(r, id) {
          const row = r.prepare('SELECT name FROM devices WHERE id = ?').get([id]);
          return row === undefined ? undefined : String(row['name']);
        },
      });
      const { bundles } = parts;
      const all = { access, bundles, calls, flow, guides, health, pauses, removals, views };
      const port = new Connections(parts, all);
      made = { clock, calls, flow, health, removals, access, port };
      h.provide('connections', port);
      h.provide('openServices', new OpenServices(parts));
      if (SITES.open) {
        h.provide('siteConnections', new SiteAccounts(parts));
        registerConnectionSource(
          'site',
          siteSource(() => h.optional('signInBrowser')),
        );
      }
      mountAccounts({ connections: () => port, store });
      pauses.register();
      h.extend('devices', (d) => d.onDisowned(namedOfConnections));
      h.extend('hostAnswers', (host) =>
        host.handle('daemon.secret_labels', () => ({ items: store().readTx(keyNames) })),
      );
      h.extend('healthParts', (parts) => parts.also(() => store().readTx(connectionFaults), ['connection']));
      h.extend('purger', (p) =>
        p.onAccounts((t, ids) => h.optional('devices')?.retell(t, withoutNames(t, ids)) ?? []),
      );
      h.extend('toolRegistry', (r) => {
        const labels = () => h.port('labels');
        r.register(connectionsTool({ connections: () => port, store, labels, clock }));
      });
      registerFacts('connections', '*', []);
      registerSystemJob('connections.renew', 'every@1m', () => {
        port.endOffers();
        return access.renewDue();
      });
      registerSystemJob('connections.health', 'every@60m', async () => {
        await port.tidy();
        await health.lookAtQuiet();
      });
      h.extend('dates', (dates) =>
        dates.register(
          'connections',
          () =>
            port.dates().map(({ name, at }) => ({
              ...{ kind: 'connection', name: `Sign-in of ${name}`, at },
              action: 'Open Connections and sign in again.',
            })),
          { announce: false }, // the sign-in card says it, once and with the button that repairs it
        ),
      );
      // After every module has registered what it has, and before the registries close.
      h.extend('connections', () => {
        refuseOrphans();
        if (!o.isTest && !guardNames().includes(RESTORE_GUARD))
          registerConnectGuard(RESTORE_GUARD, () => 'restore_not_proven');
      });
    },
    async work({ log }) {
      await made?.port.repair();
      // Not waited for: a service that hangs would switch this module off, and with it every pause and removal.
      made?.access.renewDue().catch((e: unknown) => log.error('connections.renew', e, {}));
    },
    async stop(deadline) {
      if (made === null) return;
      made.health.stop();
      made.removals.stop();
      const { clock } = made;
      const attempts = made.flow.attempts.stop();
      await made.calls.leave(clock, deadline - clock.now());
      made.access.stop();
      await attempts;
    },
  };
}
