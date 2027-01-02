import './no-network.ts';
import { type Server, type Socket, connect, createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { NetworkParts } from '../../src/web/egress/dialer.ts';
import { ownLine } from '../../src/web/egress/own-line.ts';
import type { OwnNetwork } from '../../src/web/egress/addresses.ts';
import type { ProxyParts } from '../../src/web/egress/proxy.ts';

/** Public addresses that the test network gives out. They stand in no list of documentation, which the guard refuses. */
export const PUBLIC = { a: '45.20.0.1', b: '45.20.0.2', c: '45.20.0.3', home: '45.20.0.9' };

/** For a proxy whose clients can have any port: none is held. */
export const NONE_HELD: ProxyParts['ports'] = { ready: () => Promise.resolve(), stop: () => undefined };

/**
 * The internet of a test: which name has which addresses, and what listens at an address. Whatever is not here cannot
 * be reached, and `opened` holds every address that somebody tried to connect to.
 */
export class FakeNetwork implements NetworkParts {
  readonly names = new Map<string, string[] | ((n: number) => string[])>();
  /** `<address>:<port>`, or `<address>` for all its ports, to the port on this Mac that plays it. */
  readonly places = new Map<string, number>();
  readonly opened: string[] = [];
  readonly asked: string[] = [];
  near: OwnNetwork[] = [];
  /** By which addresses the internet sees the home. */
  home?: () => Promise<string[]>;
  /** Told of each connection that begins, with 1, and that ends, with -1. */
  onOpen: (change: 1 | -1) => void = () => undefined;

  resolve(host: string): Promise<string[]> {
    this.asked.push(host);
    const found = this.names.get(host);
    if (found === undefined) return Promise.reject(new Error('ENOTFOUND'));
    const n = this.asked.filter((x) => x === host).length;
    return Promise.resolve(typeof found === 'function' ? found(n) : found);
  }
  open(address: string, port: number): Socket {
    this.onOpen(1);
    return connect({ host: '127.0.0.1', port: this.#at(address, port) }).on('close', () => this.onOpen(-1));
  }
  async openLocal(address: string, port: number, signal: AbortSignal): Promise<Socket> {
    const s = await ownLine('127.0.0.1', this.#at(address, port), signal);
    this.onOpen(1);
    return s.on('close', () => this.onOpen(-1));
  }
  #at(address: string, port: number): number {
    this.opened.push(`${address}:${port}`);
    // Port 1 of this Mac: nobody listens there, so it is refused at once.
    return this.places.get(`${address}:${port}`) ?? this.places.get(address) ?? 1;
  }
  own(): OwnNetwork[] {
    return this.near;
  }
}

/** A listener on this Mac that ends with the test. `got` counts who came. */
export async function listener(
  t: TestContext,
  on: (s: Socket) => void = (s) => s.pipe(s),
): Promise<{ port: number; got: () => number; server: Server }> {
  let got = 0;
  const sockets = new Set<Socket>();
  const server = createServer((s) => {
    got += 1;
    sockets.add(s);
    s.on('error', () => undefined);
    s.on('close', () => sockets.delete(s));
    on(s);
  });
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  t.after(async () => {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return { port: (server.address() as AddressInfo).port, got: () => got, server };
}

export function scratch(t: TestContext): string {
  const folder = mkdtempSync(join(tmpdir(), 'xinu-web-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
