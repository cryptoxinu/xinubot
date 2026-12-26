import type { HookKey, Json, Operation } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { mountTransient } from '../../gateway/mount.ts';
import { Visibility, hidden } from '../../gateway/private.ts';
import type { RouteInput } from '../../routes.ts';
import type { OpenedStore } from '../../store/index.ts';
import { isShown } from '../routes.ts';
import { findAutomation } from '../rows.ts';
import type { HookDoor } from './hook-door.ts';
import { HOOK_HEADERS, type Hooks } from './hooks.ts';

const KEY = 'POST /automations/{bot}/{slug}/hooks/{hook}/key';

/**
 * The key is told to the device that asks for it, once, and is made anew each time. The route is a transient one, so its
 * answer is kept nowhere: a repeat of the request is told that it is over, and asks for another key.
 */
export function mountHooks(o: {
  store: () => Pick<OpenedStore, 'readTx'>;
  hooks: Pick<Hooks, 'newKey'>;
  door: Pick<HookDoor, 'addressOf' | 'requireOpen'>;
}): void {
  mountTransient<RouteInput<Operation>>(KEY, {
    async run({ params }, c) {
      const id = { bot: params['bot'] ?? '', slug: params['slug'] ?? '' };
      const hook = params['hook'] ?? '';
      o.store().readTx((r) => {
        const s = findAutomation(r, id);
        if (s === null || !isShown(new Visibility(r, c.deviceId), s)) hidden('automation');
      });
      await o.door.requireOpen();
      const key = await o.hooks.newKey(id, hook);
      const told: HookKey = { hook, key, address: o.door.addressOf(hook), headers: [...HOOK_HEADERS] };
      return { status: 200, response: told as unknown as Json };
    },
    present: () => {
      throw new XinuError('conflict', 'this key was told already', { reason: 'told_once' });
    },
  });
}
