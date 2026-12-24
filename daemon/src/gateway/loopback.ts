import { type AddressInfo, type Server, createServer } from 'node:net';
import type { Duplex } from 'node:stream';
import { XinuError } from '../errors.ts';
import type { Listener } from './ports.ts';

/** The port of the daemon (E7). Another one comes from the local configuration alone. */
export const PORT = 47_615;
/** The exit code of a start that stopped because another program holds the port or the data folder. */
export const EXIT_BUSY = 75;
const HERE = '127.0.0.1';

/** Where the daemon listens on this Mac and under which name it is reached from elsewhere. */
export interface Address {
  port: number;
  /** The name of this Mac on the private network, from Xinu Host. */
  name?: string;
}

const portTaken = (port: number): XinuError =>
  new XinuError('conflict', `another program has port ${port}`, { reason: 'port_taken', port });

const listen = (server: Server, port: number): Promise<void> =>
  new Promise((resolve, reject) => {
    server.once('error', (e: NodeJS.ErrnoException) => {
      reject(e.code === 'EADDRINUSE' ? portTaken(port) : e);
    });
    server.listen({ port, host: HERE }, resolve);
  });

/** Step `guard`: whether the port is free, before anything is touched. It is tried once more when the daemon serves. */
export async function checkPort(port: number): Promise<void> {
  const probe = createServer();
  await listen(probe, port);
  await new Promise((resolve) => probe.close(resolve));
}

/** Connections from this Mac alone. Whatever forwards to the port is one of them. */
export function loopback({ port: wanted, name }: Address): Listener {
  // Half-open and without delay, as an HTTP server would take them itself.
  const server = createServer({ allowHalfOpen: true, noDelay: true, keepAlive: true });
  // Another one only when the port 0 was asked for, as a test does.
  const port = (): number => (server.address() as AddressInfo | null)?.port ?? wanted;
  return {
    get address() {
      return name ?? `${HERE}:${port()}`;
    },
    get names() {
      return [`${HERE}:${port()}`, `localhost:${port()}`, ...(name === undefined ? [] : [name])];
    },
    get port() {
      return port();
    },
    async open(take: (c: Duplex) => void, failed: (e: Error) => void) {
      server.on('connection', take);
      await listen(server, wanted);
      server.on('error', failed);
    },
    close() {
      server.close();
    },
  };
}
