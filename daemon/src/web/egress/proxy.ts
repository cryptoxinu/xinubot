import { randomBytes, timingSafeEqual } from 'node:crypto';
import { type IncomingMessage, type Server, type ServerResponse, createServer, request } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import { hostOf } from './addresses.ts';
import type { DialOpts, GuardedDialer } from './dialer.ts';
import type { HeldPorts } from './held-ports.ts';
import type { EgressLog } from './log.ts';

export interface EgressCredential {
  id: string;
  host: '127.0.0.1';
  port: number;
  username: string;
  password: string;
}
export interface EgressRequest {
  client: 'chrome' | 'child' | 'runtime' | 'container';
  space?: string;
  runId?: string;
  /** All that a child, a runtime or a container may reach, each name exactly. None is no network. */
  allowedHosts?: string[];
  /** The key of a provider entry, `<space>/<slug>`, whose model server runs on this Mac. */
  localEndpoint?: string;
  /** Of Chrome alone: hosts that it does not get, such as those of the list of advertising. It can only refuse. */
  refuses?: (host: string) => boolean;
}
/**
 * A name that no network knows. The proxy itself answers for it, once the credential is right: Chrome opens it before its
 * first page, hands over the credential there and keeps it in memory (spike E3, H3).
 */
export const PRIME_HOST = 'prime.test';
export interface EgressProxy {
  issue(s: EgressRequest): Promise<EgressCredential>;
  /** Also closes its open connections. */
  revoke(id: string): void;
}

interface Issued {
  id: string;
  digest: Buffer;
  client: EgressRequest['client'];
  runId?: string;
  hosts: ReadonlySet<string> | null;
  localEndpoint?: string;
  refuses?: (host: string) => boolean;
  /** The refused hosts that stand in the log already: a page asks for the same one hundreds of times. */
  told: Set<string>;
  open: Set<Duplex>;
}

const WEB_PORTS: readonly number[] = [80, 443];
const MOST_CONNECTIONS = 256;
const HEADERS_MS = 10_000;
/** Between two parties that talk to each other these say something about their own connection only. */
const HOP_HEADERS = new Set([
  ...['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection'],
  ...['te', 'trailer', 'transfer-encoding', 'upgrade', 'host'],
]);

/** Where packages come from, each with all names below it. */
const PACKAGE_SOURCES = [
  ...['npmjs.org', 'npmjs.com', 'yarnpkg.com', 'jsr.io', 'deno.land', 'pypi.org', 'pythonhosted.org'],
  ...['crates.io', 'rubygems.org', 'proxy.golang.org', 'sum.golang.org', 'packagist.org', 'maven.org'],
  ...['maven.apache.org', 'gradle.org', 'nuget.org', 'anaconda.org', 'anaconda.com', 'conda.io', 'hex.pm'],
  ...[
    'cocoapods.org',
    'macports.org',
    'brew.sh',
    'pub.dev',
    'cpan.org',
    'r-project.org',
    'hackage.haskell.org',
  ],
  ...['ghcr.io', 'docker.io', 'docker.com', 'quay.io', 'gcr.io', 'pkg.dev', 'public.ecr.aws'],
  ...['mcr.microsoft.com', 'debian.org', 'ubuntu.com', 'alpinelinux.org', 'apps.apple.com'],
  // They hand out the files of packages and of repositories.
  ...['github.com', 'githubusercontent.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org', 'huggingface.co'],
  ...['jsdelivr.net', 'unpkg.com', 'esm.sh', 'skypack.dev', 'cdnjs.cloudflare.com'],
];
const isPackageSource = (host: string): boolean =>
  PACKAGE_SOURCES.some((s) => host === s || host.endsWith(`.${s}`));

const digestOf = (secret: string): Buffer => Buffer.from(sha256Hex(secret), 'hex');

export interface ProxyParts {
  dialer: GuardedDialer;
  log: EgressLog;
  /** Keeps from the clients of the proxy the port numbers from which they would not reach it. */
  ports: Pick<HeldPorts, 'ready' | 'stop'>;
  newId: () => string;
  paused: () => boolean;
  /** The model server of a provider entry that the owner's signature confirms at this moment, else null. */
  localEndpoint: (entry: string) => { host: string; port: number } | null;
}

/**
 * The one way out for Chrome and for every child (rules 29 to 35). It listens on this Mac alone, only while somebody
 * holds a credential, and it forwards bytes: it opens no TLS.
 */
export class Proxy implements EgressProxy {
  readonly #p: ProxyParts;
  readonly #issued = new Map<string, Issued>();
  #listening: Promise<{ server: Server; port: number }> | null = null;
  #closed = false;

  constructor(p: ProxyParts) {
    this.#p = p;
  }

  async issue(s: EgressRequest): Promise<EgressCredential> {
    if (this.#closed) throw new XinuError('tool_failed', 'the way out is closed');
    if (this.#p.paused()) throw new XinuError('paused', 'Xinu Bot is paused');
    if (
      s.localEndpoint !== undefined &&
      (s.client === 'chrome' || this.#p.localEndpoint(s.localEndpoint) === null)
    )
      throw new XinuError('policy_blocked', 'the owner has confirmed no model server of this name for it');
    if (s.refuses !== undefined && s.client !== 'chrome')
      throw new XinuError('invalid_argument', 'only Chrome has hosts that it does not get');
    const hosts = s.client === 'chrome' ? null : new Set((s.allowedHosts ?? []).map(exactHost));
    // An install can be worded so that nobody recognises it. This way sees no path, so it cannot hold somebody to the one
    // package and version that the owner allowed, and it opens these to nobody (CHANGES 423).
    if (hosts !== null && [...hosts].some(isPackageSource))
      throw new XinuError('policy_blocked', 'a source of packages is open to no job');
    const [id, password] = [this.#p.newId(), randomBytes(32).toString('base64url')];
    const c: Issued = {
      ...{ id, digest: digestOf(password), client: s.client, open: new Set(), told: new Set() },
      hosts,
      ...(s.refuses === undefined ? {} : { refuses: s.refuses }),
      ...(s.runId === undefined ? {} : { runId: s.runId }),
      ...(s.localEndpoint === undefined ? {} : { localEndpoint: s.localEndpoint }),
    };
    this.#issued.set(id, c);
    try {
      this.#listening ??= this.#listen();
      const [{ port }] = await Promise.all([this.#listening, this.#p.ports.ready()]);
      if (!this.#issued.has(id)) throw new XinuError('tool_failed', 'it was taken back');
      return { id, host: '127.0.0.1', port, username: id, password };
    } catch (e) {
      this.revoke(id);
      throw e;
    }
  }

  revoke(id: string): void {
    const c = this.#issued.get(id);
    if (c === undefined) return;
    this.#issued.delete(id);
    cut(c);
    if (this.#issued.size === 0) this.#close();
  }

  /** Whether it listens. Without a credential it does not. */
  get listening(): boolean {
    return this.#listening !== null;
  }

  /** Closes every connection. The credentials stay good for the time after a pause. */
  cutAll(): void {
    for (const c of this.#issued.values()) cut(c);
  }

  stop(): void {
    this.#closed = true;
    for (const id of [...this.#issued.keys()]) this.revoke(id);
    this.#close();
    this.#p.ports.stop();
  }

  async #listen(): Promise<{ server: Server; port: number }> {
    const server = createServer({ headersTimeout: HEADERS_MS, maxHeaderSize: 32 * 1024 });
    server.on('connect', (req: IncomingMessage, s: Duplex, head: Buffer) => void this.#tunnel(req, s, head));
    server.on('request', (req: IncomingMessage, res: ServerResponse) => void this.#forward(req, res));
    server.on('clientError', (_, s: Duplex) => void s.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen({ host: '127.0.0.1', port: 0 }, resolve);
      });
    } catch {
      this.#listening = null;
      throw new XinuError('tool_failed', 'the way out could not be opened');
    }
    // Whoever holds a credential then has no network: there is no second way.
    server.on('error', () => undefined);
    return { server, port: (server.address() as AddressInfo).port };
  }

  #close(): void {
    const was = this.#listening;
    this.#listening = null;
    void was?.then(
      ({ server }) => {
        server.close();
        server.closeAllConnections();
      },
      () => undefined,
    );
  }

  /** Whose the request is; null for one without a good credential, which learns nothing more. */
  #holder(req: IncomingMessage): Issued | null {
    const [scheme, given = ''] = (req.headers['proxy-authorization'] ?? '').split(' ', 2);
    if (scheme?.toLowerCase() !== 'basic') return null;
    const text = Buffer.from(given, 'base64').toString('utf8');
    const at = text.indexOf(':');
    const c = this.#issued.get(text.slice(0, Math.max(0, at)));
    return c !== undefined && timingSafeEqual(c.digest, digestOf(text.slice(at + 1))) ? c : null;
  }

  async #dial(c: Issued, given: string, port: number, signal: AbortSignal): Promise<Socket> {
    const { log, dialer, localEndpoint, ports } = this.#p;
    void ports.ready();
    const host = hostOf(given);
    const { id: credentialId, client, runId } = c;
    const asker = { client, credentialId, ...(runId === undefined ? {} : { runId }) };
    const refuse = (reason: string): never => {
      log.refuse({ ...asker, host: host ?? given, port }, reason);
      throw new XinuError('policy_blocked', 'this address is not open to it', { reason });
    };
    if (c.open.size > MOST_CONNECTIONS) return refuse('too_many');
    if (host !== null && c.refuses?.(host) === true) {
      if (!c.told.has(host)) log.refuse({ ...asker, host, port }, 'advertising');
      c.told.add(host);
      throw new XinuError('policy_blocked', 'this address is not open to it', { reason: 'advertising' });
    }
    const local = c.localEndpoint === undefined ? null : localEndpoint(c.localEndpoint);
    const isLocal = local !== null && host === hostOf(local.host) && port === local.port;
    if (c.hosts !== null && !isLocal) {
      if (host === null || !c.hosts.has(host)) return refuse('not_allowed');
      if (!WEB_PORTS.includes(port)) return refuse('port');
    }
    const o: DialOpts = { ...asker, signal, ...(isLocal ? { localEndpoint: local } : {}) };
    return dialer.connect(given, port, o);
  }

  async #tunnel(req: IncomingMessage, from: Duplex, head: Buffer): Promise<void> {
    from.on('error', () => from.destroy());
    const c = this.#holder(req);
    if (c === null) return void from.end(NOBODY);
    const target = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(req.url ?? '');
    const { gone, done } = this.#kept(c, from);
    try {
      if (target === null) throw new XinuError('invalid_argument', 'no host and port');
      const to = await this.#dial(c, target[1] ?? '', Number(target[2]), gone);
      if (from.destroyed) return void to.destroy();
      joined(from, to);
      from.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length > 0) to.write(head);
      from.pipe(to);
      to.pipe(from);
    } catch (e) {
      const status = statusOf(e);
      from.end(`HTTP/1.1 ${status} ${WORDS[status] ?? ''}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      done();
    }
  }

  async #forward(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.on('error', () => res.destroy());
    const c = this.#holder(req);
    if (c === null) return void req.socket.end(NOBODY);
    const { gone, done } = this.#kept(c, res);
    try {
      const url = URL.canParse(req.url ?? '') ? new URL(req.url ?? '') : null;
      if (url?.protocol !== 'http:' || url.username !== '' || url.password !== '')
        throw new XinuError('invalid_argument', 'no address of a web page');
      if (c.client === 'chrome' && url.hostname === PRIME_HOST) {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': 0, connection: 'close' }).end();
        return done();
      }
      const port = url.port === '' ? 80 : Number(url.port);
      const to = await this.#dial(c, url.hostname, port, gone);
      if (res.destroyed) return void to.destroy();
      joined(res, to);
      // A connection of its own for each request: none that stands is ever used for another host.
      const out = request({
        ...{ createConnection: () => to, method: req.method, path: `${url.pathname}${url.search}` },
        headers: { ...passed(req.headers), host: url.host, connection: 'close' },
        setHost: false,
      });
      out.on('response', (answer) => {
        res.writeHead(answer.statusCode ?? 502, { ...passed(answer.headers), connection: 'close' });
        answer.pipe(res);
      });
      out.on('error', () => res.destroy());
      req.pipe(out);
    } catch (e) {
      res.writeHead(statusOf(e), { 'content-length': 0, connection: 'close' }).end();
      done();
    }
  }

  /** Keeps the stream with its credential, to be cut with it. */
  #kept(c: Issued, s: Duplex | ServerResponse): { gone: AbortSignal; done: () => void } {
    const end = new AbortController();
    const kept = s as Duplex;
    c.open.add(kept);
    const done = (): void => void c.open.delete(kept);
    s.once('close', () => {
      done();
      end.abort();
    });
    return { gone: end.signal, done };
  }
}

const NOBODY =
  'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="xinu"\r\n' +
  'Content-Length: 0\r\nConnection: close\r\n\r\n';
const WORDS: Readonly<Record<number, string>> = {
  ...{ 400: 'Bad Request', 403: 'Forbidden', 502: 'Bad Gateway', 503: 'Service Unavailable' },
  504: 'Gateway Timeout',
};
const STATUS: Readonly<Partial<Record<string, number>>> = {
  ...{ invalid_argument: 400, policy_blocked: 403, paused: 503, timeout: 504 },
};
const statusOf = (e: unknown): number => (e instanceof XinuError ? STATUS[e.code] : undefined) ?? 502;

function cut(c: Issued): void {
  for (const s of c.open) s.destroy();
  c.open.clear();
}
/** When one side ends, so does the other. */
function joined(a: Duplex | ServerResponse, b: Socket): void {
  a.once('close', () => b.destroy());
  b.once('close', () => a.destroy());
  b.on('error', () => b.destroy());
}
function passed(h: IncomingMessage['headers']): Record<string, string | string[]> {
  const named = new Set((h.connection ?? '').split(',').map((x) => x.trim().toLowerCase()));
  return Object.fromEntries(
    Object.entries(h).filter(
      (x): x is [string, string | string[]] =>
        x[1] !== undefined && !HOP_HEADERS.has(x[0]) && !named.has(x[0]),
    ),
  );
}
function exactHost(given: string): string {
  const host = hostOf(given);
  if (host === null) throw new XinuError('invalid_argument', 'one of the allowed hosts is no host');
  return host;
}
