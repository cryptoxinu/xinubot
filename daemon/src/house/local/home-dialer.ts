import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Datagram, IsGiven, MatterDialer } from '../ports.ts';
import { Addresses, type Home, NOWHERE, isBehindHome, isNear, isOfHome, readAddress } from './address.ts';
import { CheckedSocket, check, emptyGroup, openSocket, refuse } from './dialer.ts';
import type { Place } from './home-news.ts';
import type { WaysOut } from './ways-out.ts';

/** The group of Bonjour. */
const GROUP = { 4: '224.0.0.251', 6: 'ff02::fb' } as const;
const GROUP_PORT = 5353;
/** The one that Matter has for itself. */
const MATTER_PORT = 5540;
/** What the system says of an address or an interface that this Mac has no more. */
const IS_GONE: ReadonlySet<string> = new Set(['EADDRNOTAVAIL', 'ENODEV', 'ENXIO']);

type To = { address: string; port: number };

/**
 * The dialer of a real home: datagrams alone (R-624), on the one interface that stands in it. `home` is asked anew for each
 * datagram, in both directions, so a network that is gone, a route whose time is over and a word that came too long ago
 * end what an open socket reaches. The place is the one of its start: with another one the program starts again.
 *
 * This Mac's own addresses are refused, and those of the routers, `ways`; while these are not known, every one is, the
 * groups too, and nothing is taken in (R-626, point 3; R-628, point 10). A router can be a device too. It is reached at
 * Matter's own port alone, when `given` says that it is his.
 */
export function homeDialer(o: {
  log: Logger;
  clock: Pick<Clock, 'elapsed'>;
  place: Place;
  home: () => Home;
  ways: Pick<WaysOut, 'isOne'>;
  /** This place is not there any more, as with an address that the Mac has just lost, or no single socket can be made in it. */
  broken: (e: unknown) => void;
}): MatterDialer {
  const { log, clock, place, home, ways } = o;
  const own = { 4: place.v4, 6: place.v6 } as const;
  let macs: { of: Home['own']; all: Addresses } | null = null;
  const isThisMac = (address: string): boolean => {
    const { own: of } = home();
    if (macs === null || macs.of !== of)
      macs = { of, all: new Addresses([...(of ?? []), ...[own[4], own[6]].filter((a) => a !== null)]) };
    return macs.all.has(address);
  };
  /** Why no datagram may go there although it lies in the home. */
  const whyNot = ({ address, port }: To, given?: IsGiven): Parameters<typeof refuse>[2] => {
    if (isThisMac(address)) return 'this_mac';
    const isRouter = ways.isOne(address);
    if (isRouter === null) return 'routers_not_known';
    return isRouter && !(port === MATTER_PORT && given?.(address, port) === true) ? 'router' : undefined;
  };

  /** `at`: another home than the one there is, for a socket that must reach nobody. */
  const out =
    (family: 4 | 6, given?: IsGiven, at: () => Home = home) =>
    (to: To = { address: '', port: 0 }): To => {
      const one = readAddress(to.address)?.family === family ? to : { address: '', port: to.port };
      check(at(), log, one, { given, now: clock.elapsed() });
      const why = whyNot(one, given);
      return why === undefined ? one : refuse(log, one.address, why);
    };
  /** What comes from elsewhere is not read. The socket of the newer kind also hears the Mac's other interfaces. */
  const inside =
    (given?: IsGiven) =>
    (d: Datagram): Datagram | null => {
      // The packet may have come through a router, and nobody could say so.
      if (ways.isOne(d.address) === null) return null;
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
        return ways.isOne(all.address) === null ? refuse(log, all.address, 'routers_not_known') : all;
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
        // The other group may be heard, and whoever wants this one says what comes of it, or tries again. When another
        // program has the number of a single one, matter.js takes the next.
        const { code = '' } = e as NodeJS.ErrnoException;
        if (to === 'mdns' ? IS_GONE.has(code) : code !== 'EADDRINUSE') o.broken(e);
        throw e;
      }
    },
    own: () => [own[4], own[6]].filter((a) => a !== null),
    interface: () => place.interface,
    // Matter waits long at an address that is refused, so one of these is no better than one outside the home.
    isNear: (address) =>
      isNear(address, home(), clock.elapsed()) && !isThisMac(address) && ways.isOne(address) !== true,
  };
}
