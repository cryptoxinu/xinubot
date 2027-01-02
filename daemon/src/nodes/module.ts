import { signText } from '../gateway/identity.ts';
import { mountSocket } from '../gateway/mount.ts';
import type { DaemonModule } from '../host.ts';
import { NODE_KEYS } from '../policy/node-items.ts';
import { dropSettings, settingKeysOf } from '../policy/setting-rows.ts';
import { openOf } from '../store/index.ts';
import { LENT } from '../lent/open.ts';
import { HELPERS } from './open.ts';
import { Registry } from './registry.ts';
import { mountNodes } from './routes.ts';
import { registerNodeSigning } from './signing.ts';

/**
 * The further Macs of the owner (L30, R-683): each calls the server over the link that the phones use, does what the owner
 * has signed for it, and nothing else. `isOpen` and `isLent`: for a test.
 */
export function nodesModule({
  isOpen = HELPERS.open,
  isLent = LENT.open,
}: { isOpen?: boolean; isLent?: boolean } = {}): DaemonModule {
  let registry: Registry | null = null;
  return {
    name: 'nodes',
    core: false,
    requires: [],
    wire(h) {
      const made = new Registry({
        isOpen,
        isLent,
        trust: async (deviceId, challenge) => {
          const reply = await h.port('helper').call('system.house_trust', { deviceId, challenge });
          return {
            ...reply,
            proof: signText(h.port('identity'), `house-trust-v1\n${reply.hostPub}\n${reply.body}`),
          };
        },
        clock: h.clock,
        log: () => h.log,
        store: () => h.store,
      });
      registry = made;
      h.provide('nodes', made);
      mountSocket('/node', made);
      mountNodes(made);
      registerNodeSigning({ registry: made, clock: h.clock });
      h.extend('devices', (d) =>
        // Also of one that comes back out of an old copy: what was signed for it goes each time.
        d.onRevoked((t, id, { approvalOnly }) => {
          if (approvalOnly || t.prepare('SELECT kind FROM devices WHERE id=?').get([id])?.['kind'] !== 'node')
            openOf(t).afterCommit.push(() => made.refreshApprovals());
          if (approvalOnly) return;
          dropSettings(t, settingKeysOf(t, `${NODE_KEYS}${id}`));
          openOf(t).afterCommit.push(() => made.forget(id));
        }),
      );
    },
    stop() {
      registry?.close();
      return Promise.resolve();
    },
  };
}
