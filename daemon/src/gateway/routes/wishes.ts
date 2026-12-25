import type { WishRecord, WishesAnswer } from '@xinu/proto';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { Visibility } from '../private.ts';

/** What the bots were asked for and no tool can do yet. Only the owner passes it on, from their own device (R-126). */
export function mountWishes(all: (t: Tx, isShown: (threadId: string) => boolean) => WishRecord[]): void {
  mount<RouteInput, WishesAnswer>('GET /wishes', {
    handle(t, _, c) {
      const seen = new Visibility(t, c.deviceId);
      return { status: 200, response: { wishes: all(t, (id) => seen.thread(id)) } };
    },
  });
}
