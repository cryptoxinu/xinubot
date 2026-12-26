import { execFile } from 'node:child_process';
import { createSocket } from 'node:dgram';
import { isIP } from 'node:net';
import { promisify } from 'node:util';
import { withDeadline } from '../../clock.ts';
import type { Clock } from '../../ports.ts';

const run = promisify(execFile);
const COMMAND_MS = 3000;
const ROUTER_MS = 1500;
const NAT_PMP_PORT = 5351;
/** The private network that every installation has knows by which addresses this Mac is seen from outside. */
const PRIVATE_NETWORK_CLI = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
];

/**
 * The addresses by which the internet sees this home. Behind a router no network card of this Mac shows the one of
 * IPv4, and a page that names it would reach the router's own pages from the inside. Only this Mac and its router are
 * asked, and nothing leaves the home for it.
 */
export async function homeAddresses(clock: Clock): Promise<string[]> {
  const asked = await Promise.all([fromRouter(clock), fromPrivateNetwork()]);
  return [...new Set(asked.flat())];
}

const quiet = (file: string, args: string[]): Promise<string> =>
  run(file, args, { timeout: COMMAND_MS, maxBuffer: 16 << 20 }).then(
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

/** `Self.Addrs` of the status: each a host and a port. */
export function ownAddressesIn(status: string): string[] {
  try {
    const { Self } = JSON.parse(status) as { Self?: { Addrs?: unknown } };
    const all: unknown[] = Array.isArray(Self?.Addrs) ? Self.Addrs : [];
    return all.flatMap((a) => {
      const host = typeof a === 'string' ? a.replace(/:\d+$/, '').replace(/^\[|\]$/g, '') : '';
      return isIP(host) === 0 ? [] : [host];
    });
  } catch {
    return [];
  }
}
async function fromPrivateNetwork(): Promise<string[]> {
  for (const cli of PRIVATE_NETWORK_CLI) {
    const status = await quiet(cli, ['status', '--json', '--peers=false']);
    if (status !== '') return ownAddressesIn(status);
  }
  return [];
}
