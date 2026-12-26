import { BlockList } from 'node:net';
import { type Environment, ServerAddress } from '@matter/general';
import { type CommissionableDevice, PeerSet, ScannerSet } from '@matter/protocol';

/** The number of a device that the owner's code holds: all of it, or of eleven digits the first four bits. */
export type Numbered = { longDiscriminator: number } | { shortDiscriminator: number };

/** So many addresses behind a router are tried in one adding: a few devices can share four bits, a crowd cannot. */
const MOST = 8;

/** One adding: from the code that the owner gave until it has ended, however it ended. */
export interface Adding {
  /** Whether what fits the code was found, and all of it at addresses that are none of the home. */
  isOutside(): boolean;
  end(): void;
}
interface Open {
  numbered: Numbered;
  tried: Set<string>;
  went: boolean;
  refused: boolean;
}

const isWaiting = (d: CommissionableDevice): boolean => d.CM === 1 || d.CM === 2;
/** One address can be written in many ways, and the two that are held against each other come from two places. */
function isSame(a: string, b: string): boolean {
  const list = new BlockList();
  list.addAddress(a, 'ipv6');
  return list.check(b, 'ipv6');
}
const isPlain6 = (ip: string): boolean => ip.includes(':') && !ip.includes('%');

/**
 * Which addresses behind a router of the home the Matter driver may write to (R-614): those of the devices that are ours,
 * and while the owner adds one, those that a waiting device with the number of his code has announced.
 */
export class Given {
  #env: Environment | null = null;
  readonly #open = new Set<Open>();

  /** Where the library keeps its devices and what it has heard. */
  from(env: Environment): void {
    this.#env = env;
  }

  has = (address: string, port: number): boolean =>
    isPlain6(address) &&
    (this.#isOurs(address) || [...this.#open].some((o) => this.#mayTry(o, address, port)));

  adding(numbered: Numbered): Adding {
    const open: Open = { numbered, tried: new Set(), went: false, refused: false };
    this.#open.add(open);
    return {
      isOutside: () => open.refused && !open.went,
      end: () => void this.#open.delete(open),
    };
  }

  /** What became of a datagram, for the words of an adding that came to nothing. */
  told(address: string, port: number, end: 'went' | 'refused'): void {
    for (const open of this.#open) if (this.#fits(open, address, port)) open[end] = true;
  }

  #isOurs(address: string): boolean {
    for (const { service, descriptor } of this.#env?.maybeGet(PeerSet) ?? []) {
      const { operationalAddress: last } = descriptor;
      const all = [...service.addresses, ...(last === undefined ? [] : [last])];
      if (all.some(({ ip }) => isPlain6(ip) && isSame(ip, address))) return true;
    }
    return false;
  }

  #mayTry(open: Open, address: string, port: number): boolean {
    const key = `${address} ${port}`;
    if (open.tried.has(key)) return true;
    if (open.tried.size >= MOST || !this.#fits(open, address, port)) return false;
    open.tried.add(key);
    return true;
  }

  #fits({ numbered }: Open, address: string, port: number): boolean {
    return [...(this.#env?.maybeGet(ScannerSet) ?? [])]
      .flatMap((s) => s.getDiscoveredCommissionableDevices(numbered))
      .filter(isWaiting)
      .flatMap((d) => d.addresses)
      .some(
        (a) =>
          ServerAddress.isIp(a) &&
          a.port === port &&
          (a.ip === address || (isPlain6(a.ip) && isPlain6(address) && isSame(a.ip, address))),
      );
  }
}
