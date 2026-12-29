import type { NetworkSeen } from '@xinu/proto';
import type { HostSide, Seen } from '../house/ports.ts';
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
  let tell: (m: Seen) => void = () => undefined;
  /** What came last, also before anybody listened: Xinu Host takes it for heard and does not say it twice. */
  let last: Seen | undefined;
  let discoveryOff = false;
  function seenIn(seen: NetworkSeen): Seen {
    discoveryOff = seen.discoveryOff === true;
    return discoveryOff ? null : seen.unknown === true ? 'unknown' : (seen.mark ?? null);
  }
  const program = new Handed({ run: o.run, door: HOUSE, what: 'the program of the house' });
  client.handle('daemon.network_moved', (seen) => {
    last = seenIn(seen);
    tell(last);
    return { ok: true };
  });

  return {
    discoveryOff: () => discoveryOff,
    async mark() {
      try {
        return seenIn(await client.call('system.network_mark', {}));
      } catch (e) {
        // Xinu Host tells of the network by itself as well, so nothing waits for the next question.
        log().error('house.mark', e);
        return 'unknown';
      }
    },
    onMark(fn) {
      tell = fn;
      if (last !== undefined) fn(last);
    },
    start: (mark) => program.start((word) => client.call('house.start', { word, mark })),
    async stop() {
      program.leave();
      await client.call('house.stop', {});
    },
  };
}
