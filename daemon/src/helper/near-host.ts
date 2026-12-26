import type { NearSide } from '../house/ports.ts';
import type { HelperClient } from './client.ts';
import { Handed } from './handed.ts';

/** Each place has a way in of its own, so that no program ever gets the connection of another one. */
export const nearDoor = (slot: number): string => `near${slot}.sock`;

/** Xinu Host's part in `xinu-near`: one program for each device at home, which reaches one port (R-631). */
export function nearHost(o: { client: Pick<HelperClient, 'call'>; run: string }): NearSide {
  const places = new Map<number, Handed>();
  const place = (slot: number): Handed => {
    const there =
      places.get(slot) ??
      new Handed({ run: o.run, door: nearDoor(slot), what: 'the program for a device at home' });
    places.set(slot, there);
    return there;
  };
  return {
    start: (slot, port, mark) =>
      place(slot).start((word) => o.client.call('near.start', { slot, port, word, mark })),
    async stop(slot) {
      place(slot).leave();
      await o.client.call('near.stop', { slot });
    },
  };
}
