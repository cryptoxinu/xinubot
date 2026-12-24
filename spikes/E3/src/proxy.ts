import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { createServer, request, type IncomingMessage, type Server } from 'node:http';
import { BlockList, connect, isIP, type AddressInfo, type Socket } from 'node:net';
import type { Duplex } from 'node:stream';

/** The spike's stand-in for the daemon's proxy: resolves names itself, refuses private addresses, asks for a credential. */
export interface ProxyEntry {
  at: number;
  who: string;
  host: string;
  port: number;
  decision: 'allow' | 'refuse' | 'no_credential';
  reason?: string;
  bytesIn: number;
  bytesOut: number;
}
export interface Credential {
  username: string;
  password: string;
}
/** Answered by the proxy itself, once the credential is right. */
export const PRIME = 'http://prime.test';
export type Resolve = (host: string) => Promise<string[]>;

const blocked = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  blocked.addSubnet(net, bits, 'ipv4');
// Only global unicast (2000::/3) is let out over IPv6.
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');

export function isPublic(address: string): boolean {
  if (isIP(address) === 4) return !blocked.check(address, 'ipv4');
  return isIP(address) === 6 && globalV6.check(address, 'ipv6');
}

export const systemResolve: Resolve = async (host) => (await lookup(host, { all: true })).map((a) => a.address);

export class TestProxy {
  readonly log: ProxyEntry[] = [];
  readonly #server: Server;
  readonly #sockets = new Set<Duplex>();
  readonly #credentials = new Map<string, string>();
  readonly #fixtures: Map<string, number>;
  readonly #resolve: Resolve;
  port = 0;
  /** Hosts, and all names below them, that are refused: the list of advertising hosts of R-246. */
  block = new Set<string>();

  /** `fixtures` maps an exact `host:port` to a local port: the one hole in the block of loopback addresses. */
  constructor(fixtures: Map<string, number>, resolve: Resolve = systemResolve) {
    this.#fixtures = fixtures;
    this.#resolve = resolve;
    this.#server = createServer((req, res) => void this.#plain(req, res));
    this.#server.on('connect', (req: IncomingMessage, socket: Duplex, head: Buffer) => void this.#tunnel(req, socket, head));
    this.#server.on('connection', (s: Socket) => {
      this.#sockets.add(s);
      s.on('error', () => s.destroy());
      s.on('close', () => this.#sockets.delete(s));
    });
  }

  issue(label: string): Credential {
    const c = { username: label, password: randomBytes(32).toString('hex') };
    this.#credentials.set('Basic ' + Buffer.from(`${c.username}:${c.password}`).toString('base64'), label);
    return c;
  }

  async start(port = 0): Promise<void> {
    await new Promise<void>((ok, bad) => this.#server.once('error', bad).listen(port, '127.0.0.1', ok));
    this.port = (this.#server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const closed = new Promise<void>((ok) => this.#server.close(() => ok()));
    for (const s of this.#sockets) s.destroy();
    await closed;
  }

  get server(): string {
    return `http://127.0.0.1:${this.port}`;
  }

  #entry(host: string, port: number, who: string): ProxyEntry {
    const e: ProxyEntry = { at: Date.now(), who, host, port, decision: 'refuse', bytesIn: 0, bytesOut: 0 };
    this.log.push(e);
    return e;
  }

  #who(req: IncomingMessage): string | undefined {
    return this.#credentials.get(req.headers['proxy-authorization'] ?? '');
  }

  /** The address to dial, or null when it must be refused. The caller connects to exactly this address. */
  async #target(e: ProxyEntry): Promise<{ host: string; port: number } | null> {
    const fixture = this.#fixtures.get(`${e.host}:${e.port}`);
    if (fixture !== undefined) return { host: '127.0.0.1', port: fixture };
    const labels = e.host.split('.');
    if (labels.some((_, i) => this.block.has(labels.slice(i).join('.')))) {
      e.reason = 'blocked';
      return null;
    }
    const bare = e.host.replace(/^\[|\]$/g, '');
    let addresses: string[];
    try {
      addresses = isIP(bare) ? [bare] : await this.#resolve(bare);
    } catch {
      e.reason = 'unresolved';
      return null;
    }
    const first = addresses[0];
    if (first === undefined || !addresses.every(isPublic)) {
      e.reason = 'private_address';
      return null;
    }
    return { host: addresses.find((a) => isIP(a) === 4) ?? first, port: e.port };
  }

  async #tunnel(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on('error', () => socket.destroy());
    const m = /^(.*):(\d+)$/.exec(req.url ?? '');
    const who = this.#who(req);
    const e = this.#entry(m?.[1] ?? '', Number(m?.[2] ?? 0), who ?? '-');
    if (who === undefined) {
      e.decision = 'no_credential';
      socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="spike"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    const to = await this.#target(e);
    if (to === null) {
      socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
      return;
    }
    e.decision = 'allow';
    const up = connect(to.port, to.host, () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) up.write(head);
      up.on('data', (d) => (e.bytesIn += d.length));
      socket.on('data', (d: Buffer) => (e.bytesOut += d.length));
      up.pipe(socket);
      socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    up.on('close', () => socket.destroy());
    socket.on('close', () => up.destroy());
  }

  async #plain(req: IncomingMessage, res: import('node:http').ServerResponse): Promise<void> {
    const who = this.#who(req);
    const url = URL.canParse(req.url ?? '') ? new URL(req.url ?? '') : null;
    const e = this.#entry(url?.hostname ?? '', Number(url?.port || 80), who ?? '-');
    if (who === undefined) {
      e.decision = 'no_credential';
      res.writeHead(407, { 'proxy-authenticate': 'Basic realm="spike"' }).end();
      return;
    }
    if (url?.origin === PRIME) {
      e.decision = 'allow';
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' }).end('ok');
      return;
    }
    const to = url === null ? null : await this.#target(e);
    if (to === null || url === null) {
      res.writeHead(403).end('refused by the proxy');
      return;
    }
    e.decision = 'allow';
    const headers = { ...req.headers };
    delete headers['proxy-authorization'];
    delete headers['proxy-connection'];
    // The fixture server tells its pages apart by which credential asked; no real site is sent this.
    if (this.#fixtures.has(`${e.host}:${e.port}`)) headers['x-spike-credential'] = who;
    const up = request({ host: to.host, port: to.port, method: req.method, path: url.pathname + url.search, headers }, (r) => {
      res.writeHead(r.statusCode ?? 502, r.headers);
      r.on('data', (d: Buffer) => (e.bytesIn += d.length));
      r.pipe(res);
    });
    up.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502).end()));
    req.on('data', (d: Buffer) => (e.bytesOut += d.length));
    req.pipe(up);
  }
}
