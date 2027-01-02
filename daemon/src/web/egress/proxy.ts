import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync } from 'node:fs';
import {
  type ClientRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
  createServer,
  request,
} from 'node:http';
import { type AddressInfo, type ListenOptions, type Socket, isIP } from 'node:net';
import type { Duplex, Readable } from 'node:stream';
import { sha256Hex } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import { clearForSocket } from '../../own-socket.ts';
import type { HomeDevice } from '../../policy/hard-blocks.ts';
import { hostOf } from './addresses.ts';
import type { DialOpts, GuardedDialer } from './dialer.ts';
import type { HeldPorts } from './held-ports.ts';
import type { EgressLog } from './log.ts';

export interface Login {
  id: string;
  username: string;
  password: string;
}
export interface EgressCredential extends Login {
  host: '127.0.0.1';
  port: number;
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
  /** Of Chrome alone: this credential is for one device at home that the owner has signed, and opens nothing else (R-732). */
  home?: HomeDevice;
}
/**
 * A name that no network knows. The proxy itself answers for it, once the credential is right: Chrome opens it before its
 * first page, hands over the credential there and keeps it in memory (spike E3, H3). A bot's Mac tries its way out with it.
 */
export const PRIME_HOST = 'prime.test';
export interface EgressProxy {
  issue(s: EgressRequest): Promise<EgressCredential>;
  /** Also closes its open connections. */
  revoke(id: string): void;
  /** Which device at home this address means; null when it means none, or nobody may be asked for its name. */
  deviceAt(url: URL, isNamed: boolean): Promise<HomeDevice | null>;
}
export interface MachineRequest {
  space: string;
  /** Names that a bot's Mac never gets. `refused` hears of each once. */
  keeps?: { has(host: string): boolean; refused(host: string): void };
  pace?: Pace;
}
/**
 * `goes`: nothing is wrong. `over`: this was too much, so all that is open ends, and it is said once. `held`: it was too
 * much before, and nobody has let it go on yet.
 */
export type PaceWord = 'goes' | 'over' | 'held';
/** What a bot's Mac may do in a time (R-222). Whoever makes it keeps it from one credential to the next. */
export interface Pace {
  /** Before anything is done for a request. `host` is empty when it names none. */
  tries(host: string): PaceWord;
  /** After so many bytes have gone out. */
  sent(bytes: number): PaceWord;
}
/** One job in the account for work of a bot's Mac (L60c). It gets the hosts that the owner's word was for and no other. */
export interface WorkRequest {
  /** None: it is a server that came with a plug-in, and works for no single run. */
  runId?: string;
  hosts: readonly string[];
  /** Hears of each host once that it asked for and does not get. */
  refused?: (host: string) => void;
}
/**
 * The same way out for the bot's own Mac (L60a): every public name on the ports of the web. It comes in by a Unix
 * socket that only this account can open, `run/web.sock` in the data folder, so no port of this Mac stands between
 * (R-586, point 5). Its credential is good there and at no port, and that of nobody else is good there.
 */
export interface MachineProxy {
  issueToMachine(s: MachineRequest): Promise<Login>;
  /**
   * By the same socket, for a single job. The sources of packages are open to it as well: what it installs runs in that
   * Mac alone, in an account that holds nothing of the owner's (R-682).
   */
  issueToWork(s: WorkRequest): Promise<Login & { digest: string }>;
  /** Lets a job that runs already go on with the credential that it has. */
  keepWork(s: WorkRequest & { kept: { id: string; digest: string } }): Promise<void>;
  revoke(id: string): void;
  /** False: nobody can say by which address the internet sees this home, so that one is not refused (R-604). */
  knowsHome(): Promise<boolean>;
}

/** `port`: on the loopback, for programs of this Mac. `socket`: for the program that runs a guest. */
type DoorName = 'port' | 'socket';
type Open = { server: Server; port: number | null };

interface Issued {
  id: string;
  door: DoorName;
  digest: Buffer;
  client: EgressRequest['client'] | 'machine' | 'machine_shell';
  runId?: string;
  hosts: ReadonlySet<string> | null;
  localEndpoint?: string;
  home?: HomeDevice;
  refuses?: { has(host: string): boolean; as: 'advertising' | 'kept_place'; tell?: (host: string) => void };
  /** Hears of the hosts that are not among its own. */
  misses?: (host: string) => void;
  /**
   * The refused hosts that stand in the log already: a page asks for the same one hundreds of times. A program can make up
   * a new name each time, so there is an end to it.
   */
  told: Set<string>;
  open: Set<Duplex>;
  pace?: Pace;
}

const WEB_PORTS: readonly number[] = [80, 443];
const MOST_CONNECTIONS = 256;
const HEADERS_MS = 10_000;
const MOST_TOLD = 500;
/** The reason in the log and in the answer when a bot's Mac did too much. */
const PACE = 'pace';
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
  /** Where the socket for a bot's Mac lies. Without it there is no way out for one. */
  socket?: string;
  knowsHome?: () => Promise<boolean>;
  /** Without it there is no way to a device at home. */
  deviceAt?: EgressProxy['deviceAt'];
}

/**
 * The one way out for Chrome, for every child and for the bot's own Mac (rules 29 to 35). It listens on this Mac alone,
 * at each door only while somebody holds a credential for it, and it forwards bytes: it opens no TLS.
 */
export class Proxy implements EgressProxy, MachineProxy {
  readonly #p: ProxyParts;
  readonly #issued = new Map<string, Issued>();
  readonly #doors: Record<DoorName, Promise<Open> | null> = { port: null, socket: null };
  /** A socket takes its name along when it closes, so the next one waits for that. */
  #gone: Promise<void> = Promise.resolve();
  #closed = false;

  constructor(p: ProxyParts) {
    this.#p = p;
  }

  async issue(s: EgressRequest): Promise<EgressCredential> {
    this.#refuseShut();
    if (
      s.localEndpoint !== undefined &&
      (s.client === 'chrome' || this.#p.localEndpoint(s.localEndpoint) === null)
    )
      throw new XinuError('policy_blocked', 'the owner has confirmed no model server of this name for it');
    if (s.refuses !== undefined && s.client !== 'chrome')
      throw new XinuError('invalid_argument', 'only Chrome has hosts that it does not get');
    if (s.home !== undefined && (s.client !== 'chrome' || s.runId === undefined))
      throw new XinuError('invalid_argument', 'only a page of a run is at a device at home');
    const hosts = s.client === 'chrome' ? null : new Set((s.allowedHosts ?? []).map(exactHost));
    // An install can be worded so that nobody recognises it. This way sees no path, so it cannot hold somebody to the one
    // package and version that the owner allowed, and it opens these to nobody (CHANGES 423).
    if (hosts !== null && [...hosts].some(isPackageSource))
      throw new XinuError('policy_blocked', 'a source of packages is open to no job');
    const { login, port } = await this.#admit('port', {
      ...{ client: s.client, hosts },
      ...(s.refuses === undefined ? {} : { refuses: { has: s.refuses, as: 'advertising' } }),
      ...(s.runId === undefined ? {} : { runId: s.runId }),
      ...(s.localEndpoint === undefined ? {} : { localEndpoint: s.localEndpoint }),
      ...(s.home === undefined ? {} : { home: s.home }),
    });
    if (port === null) throw new XinuError('tool_failed', 'the way out has no port');
    return { ...login, host: '127.0.0.1', port };
  }

  async issueToMachine(s: MachineRequest): Promise<Login> {
    this.#refuseShut();
    if (this.#p.socket === undefined)
      throw new XinuError('unsupported', "there is no way out for a bot's Mac here");
    const { keeps, pace } = s;
    const { login } = await this.#admit('socket', {
      ...{ client: 'machine', hosts: null },
      ...(pace === undefined ? {} : { pace }),
      ...(keeps === undefined
        ? {}
        : {
            refuses: {
              ...{ has: (host: string) => keeps.has(host), as: 'kept_place' },
              tell: (host: string) => keeps.refused(host),
            },
          }),
    });
    return login;
  }

  async issueToWork(s: WorkRequest): Promise<Login & { digest: string }> {
    const { login } = await this.#admit('socket', this.#ofWork(s));
    return { ...login, digest: digestOf(login.password).toString('hex') };
  }
  async keepWork({ kept, ...s }: Parameters<MachineProxy['keepWork']>[0]): Promise<void> {
    await this.#admit('socket', this.#ofWork(s), { id: kept.id, digest: Buffer.from(kept.digest, 'hex') });
  }
  #ofWork(s: WorkRequest): Omit<Issued, 'id' | 'door' | 'digest' | 'open' | 'told'> {
    this.#refuseShut();
    if (this.#p.socket === undefined)
      throw new XinuError('unsupported', "there is no way out for a bot's Mac here");
    return {
      ...{ client: 'machine_shell', hosts: new Set(s.hosts.map(exactHost)) },
      ...(s.runId === undefined ? {} : { runId: s.runId }),
      ...(s.refused === undefined ? {} : { misses: s.refused }),
    };
  }

  knowsHome(): Promise<boolean> {
    return this.#p.knowsHome?.() ?? Promise.resolve(false);
  }

  deviceAt(url: URL, isNamed: boolean): Promise<HomeDevice | null> {
    return this.#p.deviceAt?.(url, isNamed) ?? Promise.resolve(null);
  }

  #refuseShut(): void {
    if (this.#closed) throw new XinuError('tool_failed', 'the way out is closed');
    if (this.#p.paused()) throw new XinuError('paused', 'Xinu Bot is paused');
  }

  /** Lets one in at this door, which opens for the first. */
  async #admit(
    door: DoorName,
    of: Omit<Issued, 'id' | 'door' | 'digest' | 'open' | 'told'>,
    kept?: { id: string; digest: Buffer },
  ): Promise<{ login: Login; port: number | null }> {
    const password = randomBytes(32).toString('base64url');
    const { id, digest } = kept ?? { id: this.#p.newId(), digest: digestOf(password) };
    this.#issued.set(id, { ...of, ...{ id, door, digest, open: new Set(), told: new Set() } });
    try {
      const [{ port }] = await Promise.all([
        (this.#doors[door] ??= this.#listen(door)),
        // Who comes in by the socket has no port that could be blocked.
        door === 'port' ? this.#p.ports.ready() : undefined,
      ]);
      if (!this.#issued.has(id)) throw new XinuError('tool_failed', 'it was taken back');
      return { login: { id, username: id, password }, port };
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
    if (![...this.#issued.values()].some((x) => x.door === c.door)) this.#close(c.door);
  }

  /** Whether it listens. Without a credential it does not. */
  get listening(): boolean {
    return this.isOpen('port') || this.isOpen('socket');
  }
  isOpen(door: DoorName): boolean {
    return this.#doors[door] !== null;
  }

  /** Closes every connection. The credentials stay good for the time after a pause. */
  cutAll(): void {
    for (const c of this.#issued.values()) cut(c);
  }

  stop(): void {
    this.#closed = true;
    for (const id of [...this.#issued.keys()]) this.revoke(id);
    this.#close('port');
    this.#close('socket');
    this.#p.ports.stop();
  }

  async #listen(door: DoorName): Promise<Open> {
    const server = createServer({ headersTimeout: HEADERS_MS, maxHeaderSize: 32 * 1024 });
    server.on(
      'connect',
      (req: IncomingMessage, s: Duplex, head: Buffer) => void this.#tunnel(door, req, s, head),
    );
    server.on('request', (req: IncomingMessage, res: ServerResponse) => void this.#forward(door, req, res));
    server.on('clientError', (_, s: Duplex) => void s.destroy());
    try {
      if (door === 'socket') await this.#gone;
      const at = this.#place(door);
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(at, resolve);
      });
      if (at.path !== undefined) chmodSync(at.path, 0o600);
    } catch {
      server.close();
      this.#doors[door] = null;
      throw new XinuError('tool_failed', 'the way out could not be opened');
    }
    // Whoever holds a credential then has no network: there is no second way.
    server.on('error', () => undefined);
    return { server, port: door === 'port' ? (server.address() as AddressInfo).port : null };
  }

  #place(door: DoorName): ListenOptions {
    const { socket } = this.#p;
    if (door === 'port' || socket === undefined) return { host: '127.0.0.1', port: 0 };
    clearForSocket(socket);
    return { path: socket };
  }

  #close(door: DoorName): void {
    const was = this.#doors[door];
    if (was === null) return;
    this.#doors[door] = null;
    const gone = was.then(
      ({ server }) => {
        server.close();
        server.closeAllConnections();
      },
      () => undefined,
    );
    if (door === 'socket') this.#gone = gone;
  }

  /** Whose the request is; null for one without a good credential, which learns nothing more. */
  #holder(door: DoorName, req: IncomingMessage): Issued | null {
    const [scheme, given = ''] = (req.headers['proxy-authorization'] ?? '').split(' ', 2);
    if (scheme?.toLowerCase() !== 'basic') return null;
    const text = Buffer.from(given, 'base64').toString('utf8');
    const at = text.indexOf(':');
    const c = this.#issued.get(text.slice(0, Math.max(0, at)));
    if (c?.door !== door) return null;
    return timingSafeEqual(c.digest, digestOf(text.slice(at + 1))) ? c : null;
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
    if (host !== null && c.refuses?.has(host) === true) {
      const { as: reason, tell } = c.refuses;
      if (!c.told.has(host) && c.told.size < MOST_TOLD) {
        c.told.add(host);
        log.refuse({ ...asker, host, port }, reason);
        tell?.(host);
      }
      throw new XinuError('policy_blocked', 'this address is not open to it', { reason });
    }
    if (c.open.size > MOST_CONNECTIONS) return refuse('too_many');
    if (client === 'machine') {
      // A bank that is asked for by its number could not be told from any other place.
      if (host !== null && isIP(host) !== 0) return refuse('no_name');
      if (!WEB_PORTS.includes(port)) return refuse('port');
    }
    const local = c.localEndpoint === undefined ? null : localEndpoint(c.localEndpoint);
    const isLocal = local !== null && host === hostOf(local.host) && port === local.port;
    if (c.hosts !== null && !isLocal) {
      if (host === null || !c.hosts.has(host)) {
        if (host !== null && !c.told.has(host) && c.told.size < MOST_TOLD) {
          c.told.add(host);
          c.misses?.(host);
        }
        return refuse('not_allowed');
      }
      if (!WEB_PORTS.includes(port)) return refuse('port');
    }
    const { home } = c;
    if (home !== undefined && (host !== home.host || port !== home.port)) return refuse('not_allowed');
    const o: DialOpts = {
      ...{ ...asker, signal },
      ...(isLocal ? { localEndpoint: local } : {}),
      ...(home === undefined ? {} : { home }),
    };
    return dialer.connect(given, port, o);
  }

  /** Whatever becomes of a request, it counts first: a refused one costs work here too. */
  #count(c: Issued, given: string, port: number, isPrime = false): void {
    const word = c.pace?.tries(hostOf(given) ?? '') ?? 'goes';
    // The page of the reserved name goes nowhere, so it is there also while the way out is held.
    if (word === 'goes' || (word === 'held' && isPrime)) return;
    this.#over(c, word, given, port);
    throw new XinuError('policy_blocked', 'it did too much, so its way out is closed', { reason: PACE });
  }
  /** The try that was too much stands in the log. Those after it would only fill it. */
  #over(c: Issued, word: PaceWord, given: string, port: number): void {
    if (word !== 'over') return;
    const { id: credentialId, client } = c;
    cut(c);
    this.#p.log.refuse({ client, credentialId, host: hostOf(given) ?? given, port }, PACE);
  }
  /** The same for a request that is written anew: its address and its lines hold what the asker wants, as much as its body. */
  #countsAll(
    c: Issued,
    to: Socket,
    [body, out]: [Readable, ClientRequest],
    { host, port }: { host: string; port: number },
  ): void {
    const { pace } = c;
    if (pace === undefined) return;
    let known = 0;
    const look = (): void => {
      const sent = to.bytesWritten - known;
      known += sent;
      if (sent > 0) this.#over(c, pace.sent(sent), host, port);
    };
    body.on('data', look);
    out.once('finish', look);
    to.once('close', look);
  }
  /** Counts what goes out on `s`, which its reader takes at the same time. `sent`: so much has gone out already. */
  #counts(c: Issued, s: Readable, { host, port, sent }: { host: string; port: number; sent: number }): void {
    const { pace } = c;
    if (pace === undefined) return;
    const count = (bytes: number): void => this.#over(c, pace.sent(bytes), host, port);
    if (sent > 0) count(sent);
    s.on('data', (chunk: Buffer) => count(chunk.length));
  }

  async #tunnel(door: DoorName, req: IncomingMessage, from: Duplex, head: Buffer): Promise<void> {
    from.on('error', () => from.destroy());
    const c = this.#holder(door, req);
    if (c === null) return void from.end(NOBODY);
    const target = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(req.url ?? '');
    const { gone, done } = this.#kept(c, from);
    try {
      const [host, port] = [target?.[1] ?? '', Number(target?.[2] ?? 0)];
      this.#count(c, host, port);
      if (target === null) throw new XinuError('invalid_argument', 'no host and port');
      const to = await this.#dial(c, host, port, gone);
      if (from.destroyed) return void to.destroy();
      joined(from, to);
      from.write('HTTP/1.1 200 Connection established\r\n\r\n');
      if (head.length > 0) to.write(head);
      from.pipe(to);
      this.#counts(c, from, { host, port, sent: head.length });
      to.pipe(from);
    } catch (e) {
      const status = statusOf(e);
      from.end(`HTTP/1.1 ${status} ${WORDS[status] ?? ''}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      done();
    }
  }

  async #forward(door: DoorName, req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.on('error', () => res.destroy());
    const c = this.#holder(door, req);
    if (c === null) return void req.socket.end(NOBODY);
    const { gone, done } = this.#kept(c, res);
    try {
      const url = URL.canParse(req.url ?? '') ? new URL(req.url ?? '') : null;
      const port = url === null || url.port === '' ? 80 : Number(url.port);
      const isPrime = (c.client === 'chrome' || c.client === 'machine') && url?.hostname === PRIME_HOST;
      this.#count(c, url?.hostname ?? '', port, isPrime);
      if (url?.protocol !== 'http:' || url.username !== '' || url.password !== '')
        throw new XinuError('invalid_argument', 'no address of a web page');
      if (isPrime) {
        res.writeHead(200, { 'content-type': 'text/plain', 'content-length': 0, connection: 'close' }).end();
        return done();
      }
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
      this.#countsAll(c, to, [req, out], { host: url.hostname, port });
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
