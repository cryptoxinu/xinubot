import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { withDeadline } from '../../clock.ts';
import type { Clock } from '../../ports.ts';
import { refusedAddress } from './addresses.ts';

const run = promisify(execFile);
/** The three together stay under the ten seconds that the dialer gives a look. */
const COMMAND_MS = 2000;
const ROUTER_MS = 1500;
/** The private network asks its own servers, and gives up by itself before that. */
const NETCHECK_MS = 6000;
const NAT_PMP_PORT = 5351;
/** The private network that every installation has knows by which addresses this Mac is seen from outside. */
const PRIVATE_NETWORK_CLI = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
];

/**
 * The addresses by which the internet sees this home. Behind a router no network card of this Mac shows the one of
 * IPv4, and a page that names it would reach the router's own pages from the inside. This Mac and its router are asked,
 * and when neither knows it, the private network looks: it asks only the servers that it speaks with all day anyway, so no
 * other service hears of it (R-604).
 */
export async function homeAddresses(clock: Clock): Promise<string[]> {
  const near = (await Promise.all([fromRouter(clock), fromPrivateNetwork(clock)])).flat();
  return [...new Set(near.some(isOutside) ? near : [...near, ...(await fromItsServers(clock))])];
}
/** One that the internet can reach. Of IPv6 the network cards of this Mac show what the home was given. */
export const isOutside = (address: string): boolean =>
  isIP(address) === 4 && refusedAddress(address) === null;

const quiet = (file: string, args: string[], timeout = COMMAND_MS): Promise<string> =>
  run(file, args, { timeout, maxBuffer: 16 << 20 }).then(
    (r) => r.stdout,
    () => '',
  );

export const gatewayIn = (route: string): string | null => {
  const found = /^\s*gateway:\s*(\S+)\s*$/m.exec(route)?.[1] ?? '';
  return isIP(found) === 4 ? found : null;
};

/** The answer to "what is the outer address" of NAT-PMP (RFC 6886, 3.2): twelve bytes, the address in the last four. */
export function outerAddressIn(answer: Uint8Array): string | null {
  const b = Buffer.from(answer);
  if (b.length < 12 || b[0] !== 0 || b[1] !== 128 || b.readUInt16BE(2) !== 0) return null;
  const ip = [...b.subarray(8, 12)].join('.');
  return ip === '0.0.0.0' ? null : ip;
}

async function fromRouter(clock: Clock): Promise<string[]> {
  const gateway = gatewayIn(await quiet('/sbin/route', ['-n', 'get', 'default']));
  if (gateway === null) return [];
  const socket = createSocket('udp4');
  try {
    const answer = new Promise<Uint8Array>((resolve, reject) => {
      socket.on('error', reject);
      socket.on('message', (m, from) => {
        if (from.address === gateway) resolve(m);
      });
      socket.send(Buffer.from([0, 0]), NAT_PMP_PORT, gateway);
    });
    const ip = outerAddressIn(await withDeadline(clock, ROUTER_MS, answer, () => new Error('no answer')));
    return ip === null ? [] : [ip];
  } catch {
    // Many routers do not speak it.
    return [];
  } finally {
    socket.close();
  }
}

/** The host of a text such as `45.20.0.1:41641` or `[2a00::1]:41641`. */
function hostIn(given: unknown): string[] {
  const host = typeof given === 'string' ? given.replace(/:\d+$/, '').replace(/^\[|\]$/g, '') : '';
  return isIP(host) === 0 ? [] : [host];
}
/** `Self.Addrs` of the status: each a host and a port. */
export function ownAddressesIn(status: string): string[] {
  try {
    const { Self } = JSON.parse(status) as { Self?: { Addrs?: unknown } };
    const all: unknown[] = Array.isArray(Self?.Addrs) ? Self.Addrs : [];
    return all.flatMap(hostIn);
  } catch {
    return [];
  }
}
/** `GlobalV4` and `GlobalV6` of `netcheck`: how its servers see this Mac. */
export function seenIn(report: string): string[] {
  try {
    const { GlobalV4, GlobalV6 } = JSON.parse(report) as { GlobalV4?: unknown; GlobalV6?: unknown };
    return [GlobalV4, GlobalV6].flatMap(hostIn);
  } catch {
    return [];
  }
}
const fromPrivateNetwork = async (clock: Clock): Promise<string[]> =>
  ownAddressesIn(await firstWord(clock, PRIVATE_NETWORK_CLI, ['status', '--json', '--peers=false']));
const fromItsServers = async (clock: Clock): Promise<string[]> =>
  seenIn(await firstWord(clock, PRIVATE_NETWORK_CLI, ['netcheck', '--format=json'], NETCHECK_MS));

/** What the first of these programs says that says anything. They share the time: one that hangs leaves the others none. */
export async function firstWord(
  clock: Clock,
  programs: readonly string[],
  args: string[],
  ms = COMMAND_MS,
): Promise<string> {
  const end = clock.elapsed() + ms;
  for (const program of programs) {
    const left = Math.floor(end - clock.elapsed());
    const answer = left > 0 ? await quiet(program, args, left) : '';
    if (answer !== '') return answer;
  }
  return '';
}
