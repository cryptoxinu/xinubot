import { createSocket, type Socket as Udp } from 'node:dgram';
import { createServer, type AddressInfo, type Server } from 'node:net';

interface Hit {
  tcp: number;
  udp: number;
  first?: string;
}
/** One TCP and one UDP port for each route, so that whatever arrives names the route it came by. */
export class Listener {
  readonly ports: Record<string, number> = {};
  readonly hits: Record<string, Hit> = {};
  readonly #open: (Server | Udp)[] = [];

  async start(routes: readonly string[], hosts: readonly string[] = ['127.0.0.1', '::1']): Promise<void> {
    for (const route of routes) {
      const hit: Hit = { tcp: 0, udp: 0 };
      this.hits[route] = hit;
      // The port the system gives for TCP may be taken for UDP or on the next address: then another one.
      for (let tries = 1; this.ports[route] === undefined; tries++)
        await this.#listen(hosts, hit).then(
          (port) => (this.ports[route] = port),
          (e: NodeJS.ErrnoException) => {
            if (e.code !== 'EADDRINUSE' || tries === 20) throw e;
          },
        );
    }
  }

  async #listen(hosts: readonly string[], hit: Hit): Promise<number> {
    let port = 0;
    const open: (Server | Udp)[] = [];
    try {
      for (const host of hosts) {
        const tcp = createServer((s) => {
          hit.tcp++;
          s.on('error', () => s.destroy());
          s.once('data', (d) => {
            hit.first ??= d.toString('latin1').split('\r\n')[0]?.slice(0, 80) ?? '';
            s.end('HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok');
          });
        });
        await new Promise<void>((ok, bad) => tcp.once('error', bad).listen(port, host, ok));
        open.push(tcp);
        port = (tcp.address() as AddressInfo).port;
        const udp = createSocket(host.includes(':') ? 'udp6' : 'udp4');
        udp.on('message', () => void hit.udp++);
        await new Promise<void>((ok, bad) => udp.once('error', bad).bind(port, host, ok));
        open.push(udp);
      }
    } catch (e) {
      for (const s of open) s.close();
      throw e;
    }
    this.#open.push(...open);
    return port;
  }

  reset(): void {
    for (const h of Object.values(this.hits)) {
      h.tcp = 0;
      h.udp = 0;
      delete h.first;
    }
  }

  stop(): void {
    for (const s of this.#open) s.close();
  }
}
