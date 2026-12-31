import { BlockList, isIP } from 'node:net';
import { type HomeDevice, isHomeNumber, isPrivateHost } from '../../policy/hard-blocks.ts';
import type { OwnNetwork } from './addresses.ts';

/** The networks that a cable or the air brings to this Mac. Those of its virtual machines and tunnels have other names. */
const WIRE = /^en\d+$/;

/**
 * Why this number is no device at home, null when it is one (R-732): it has to stand beside this Mac in a network of its own
 * cable or air. This Mac itself is none, by none of its numbers, for its own services listen there; nor is what a virtual
 * machine or a tunnel reaches, nor any number that names no single device of a home.
 */
export function refusedDevice(address: string, own: readonly OwnNetwork[]): string | null {
  if (!isHomeNumber(address)) return 'private_address';
  if (own.some((o) => o.address === address)) return 'own_address';
  const holds = ({ address: at, prefix }: OwnNetwork): boolean => {
    if (isIP(at) !== 4 || !Number.isInteger(prefix) || prefix < 8 || prefix > 32) return false;
    const network = new BlockList();
    network.addSubnet(at, prefix, 'ipv4');
    return network.check(address, 'ipv4');
  };
  const near = own.filter(holds);
  if (near.length === 0) return 'not_beside';
  return near.every((o) => WIRE.test(o.name ?? '')) ? null : 'virtual_network';
}

/**
 * The device at home that an address means, with its number as it is at this moment. `resolve`: only for a name that the
 * owner has written, since a name that is looked up tells whoever answers for it. Null: it means none.
 */
export async function deviceAt(
  url: URL,
  host: string | null,
  o: { own: readonly OwnNetwork[]; resolve: ((host: string) => Promise<string[]>) | null },
): Promise<HomeDevice | null> {
  if (host === null || !/^https?:$/.test(url.protocol) || !isPrivateHost(host)) return null;
  const port = url.port === '' ? (url.protocol === 'https:' ? 443 : 80) : Number(url.port);
  const isGood = (a: string): boolean => refusedDevice(a, o.own) === null;
  if (isIP(host) !== 0) return isGood(host) ? { host, address: host, port } : null;
  const found = ((await o.resolve?.(host)) ?? []).filter((a) => isIP(a) === 4);
  // One bad answer refuses the name: whoever answers for it chooses which one we would take.
  const [address] = found;
  return address !== undefined && found.every(isGood) ? { host, address, port } : null;
}
