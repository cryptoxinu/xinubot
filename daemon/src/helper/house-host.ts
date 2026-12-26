import type { HostSide, Mark } from '../house/ports.ts';
import type { Logger } from '../log.ts';
import type { HelperClient } from './client.ts';
import { Handed } from './handed.ts';

/** Beside the lock of the data folder, and there only while a program is on its way. */
export const HOUSE = 'house.sock';

/** Xinu Host's part in the house (R-462). */
export function houseHost(o: {
  client: Pick<HelperClient, 'call' | 'handle'>;
  /** The folder `run` of the data. */
  run: string;
  log: () => Logger;
}): HostSide {
  const { client, log } = o;
  let tell: (m: Mark | null) => void = () => undefined;
  const program = new Handed({ run: o.run, door: HOUSE, what: 'the program of the house' });
  client.handle('daemon.network_moved', ({ mark }) => {
    tell(mark ?? null);
    return { ok: true };
  });

  return {
    async mark() {
      try {
        return (await client.call('system.network_mark', {})).mark ?? null;
      } catch (e) {
        // Xinu Host tells of the network by itself as well, so nothing waits for the next question.
        log().error('house.mark', e);
        return null;
      }
    },
    onMark(fn) {
      tell = fn;
    },
    start: () => program.start((word) => client.call('house.start', { word })),
    async stop() {
      program.leave();
      await client.call('house.stop', {});
    },
  };
}
