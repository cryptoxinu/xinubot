import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Datagram, IsGiven, MatterDialer } from '../ports.ts';
import { type Home, NOWHERE, isBehindHome, isNear, isOfHome, readAddress } from './address.ts';
import { CheckedSocket, check, emptyGroup, openSocket } from './dialer.ts';
import type { Place } from './home-news.ts';

/** The group of Bonjour. */
const GROUP = { 4: '224.0.0.251', 6: 'ff02::fb' } as const;
const GROUP_PORT = 5353;
type To = { address: string; port: number };

/**
 * The dialer of a real home: datagrams alone (R-624), on the one interface that stands in it. `home` is asked anew for each
 * datagram, in both directions, so a network that is gone, a route whose time is over and a word that came too long ago
 * end what an open socket reaches. The place is the one of its start: with another one the program starts again.
 */
export function homeDialer(o: {
  log: Logger;
  clock: Pick<Clock, 'elapsed'>;
  place: Place;
  home: () => Home;
  /** A socket could not be made here, as with an address that the Mac has just lost. */
  broken: (e: unknown) => void;
}): MatterDialer {
  const { log, clock, place, home } = o;
  const own = { 4: place.v4, 6: place.v6 } as const;

  /** `at`: another home than the one there is, for a socket that must reach nobody. */
  const out =
    (family: 4 | 6, given?: IsGiven, at: () => Home = home) =>
    (to: To = { address: '', port: 0 }): To => {
      const one = readAddress(to.address)?.family === family ? to : { address: '', port: to.port };
      check(at(), log, one, { given, now: clock.elapsed() });
      return one;
    };
  /** What comes from elsewhere is not read. The socket of the newer kind also hears the Mac's other interfaces. */
  const inside =
    (given?: IsGiven) =>
    (d: Datagram): Datagram | null => {
      const isGiven = (): boolean =>
        given !== undefined && isBehindHome(d.address, home(), clock.elapsed()) && given(d.address, d.port);
      return isOfHome(d.address, home()) || isGiven() ? d : null;
    };

  async function group(family: 4 | 6): Promise<CheckedSocket> {
    // The older kind names the interface by its address there.
    const on = family === 4 ? (place.v4 ?? '') : `::%${place.interface}`;
    const socket = await openSocket(family, {
      ...{ port: GROUP_PORT, address: family === 4 ? '0.0.0.0' : '::' },
      group: { address: GROUP[family], on },
    });
    const all = { address: family === 4 ? GROUP[4] : `${GROUP[6]}%${place.interface}`, port: GROUP_PORT };
    const one = out(family);
    return new CheckedSocket({
      ...{ socket, family, read: inside() },
      to: (to) => {
        if (to !== undefined) return one(to);
        // The group is no address of the home, so whether there is a home now is asked here.
        if (home().interface !== place.interface) return one();
        return all;
      },
    });
  }
  async function single(family: 4 | 6, port: number, given?: IsGiven): Promise<CheckedSocket> {
    const at = own[family];
    if (at === null) {
      if (family === 4) throw new Error('this home has no address of the older kind');
      // matter.js does not start without the newer kind.
      const socket = await openSocket(6, { port, address: '::1' });
      return new CheckedSocket({ socket, family, to: out(6, undefined, () => NOWHERE), read: () => null });
    }
    // Of the newer kind the system chooses the address of this side: a device behind a router cannot answer a link-local one.
    const socket = await openSocket(family, { port, address: family === 4 ? at : '::' });
    return new CheckedSocket({ socket, family, to: out(family, given), read: inside(given) });
  }

  return {
    async udp(to, { family = 4, port = 0, given } = {}) {
      if (to === 'mdns' && own[family] === null) return emptyGroup(family);
      try {
        return await (to === 'mdns' ? group(family) : single(family, port, given));
      } catch (e) {
        // When another program has the number of a single one, matter.js takes the next.
        if (to === 'mdns' || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE') o.broken(e);
        throw e;
      }
    },
    own: () => [own[4], own[6]].filter((a) => a !== null),
    interface: () => place.interface,
    isNear: (address) => isNear(address, home(), clock.elapsed()),
  };
}
