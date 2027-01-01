import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { type WebSocket, WebSocketServer } from 'ws';
import { FakeNetwork, PUBLIC } from './fake-network.ts';

/** How a path answers. What is left out is 200, HTML and an empty page. */
export interface Answer {
  status?: number;
  type?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  /**
   * `start`: no answer at all. `middle`: half of the body, and then nothing. `cut`: half, and the line is cut. `gone`: the
   * line is cut before a word of the answer.
   */
  stall?: 'start' | 'middle' | 'cut' | 'gone';
}
/** `n` counts how often the path was asked before, from 1, so that a page can change. */
export type Behaviour = Answer | ((n: number, r: Asked) => Answer | Promise<Answer>);
export interface Asked {
  host: string;
  path: string;
  method: string;
  headers: IncomingHttpHeaders;
  body: string;
  /** The same as it came, for whoever sends a file. */
  bytes: Buffer;
}
export interface FixtureWeb {
  /** Its names and addresses. Hosts of the examples are on it; `net.names` takes more. */
  net: FakeNetwork;
  /** The authority that signed its certificate, made for this run alone. */
  ca: string;
  /** For a site of a test's own, under the same authority. */
  identity: { key: string; cert: string };
  /** Where it listens on this Mac. */
  port: number;
  url(host: string, path: string): string;
  /** `/path` for every host, `host/path` for one, or `host` or `host/*` for whatever else is asked for there. */
  set(path: string, b: Behaviour): void;
  /** Who takes the sockets of this host. Where nobody does, one is answered as any other request is. */
  onSocket(host: string, fn: (ws: WebSocket, path: string, headers: IncomingHttpHeaders) => void): void;
  hits(path?: string): number;
  asked: Asked[];
  /** The status that this request got. */
  answered(one: Asked): number | undefined;
  close(): Promise<void>;
}

const HOSTS = ['example.com', 'example.org', 'example.net'];
const SERVICES = [
  'push.apple.com',
  'tavily.com',
  'exa.ai',
  'grok.com',
  'jina.ai',
  'anthropic.com',
  'openai.com',
];
/** Where releases lie, and where a download is sent on to. */
export const RELEASE_HOSTS = ['github.com', 'objects.githubusercontent.com', 'api.github.com'];
/** Where packages come from, and only for the daemon itself (`package-web.ts`). */
const PACKAGE_HOSTS = ['registry.npmjs.org', 'pypi.org', 'files.pythonhosted.org'];
/** Where the sign-ins of the big providers are (`fake-auth`). */
const SIGN_INS = [
  ...['accounts.google.com', 'oauth2.googleapis.com', 'login.microsoftonline.com', 'slack.com'],
  ...['auth.example.com', 'own.example.com', 'key.example.com', 'api.example.com'],
  // Their files (`fake-cloud.ts`), and where they keep the mail (`fake-mail`).
  ...['www.googleapis.com', 'graph.microsoft.com', 'files.1drv.com', 'files.sharepoint.com'],
  ...['gmail.googleapis.com', 'mail.me.com', 'mail.yahoo.com', 'people.googleapis.com'],
  'sheets.googleapis.com',
  // X's own interface (`fake-x`), and its website.
  ...['api.x.com', 'x.com'],
  // Calendars and address books beside those of the two suites (`fake-dav.ts`).
  'icloud.com',
];
/** Where GitHub is asked, and where it keeps the logs of its runners. */
const GITHUB_HOSTS = ['sample.blob.core.windows.net'];
const ISSUE_HOSTS = ['api.linear.app', 'sentry.io', 'api.trello.com'];
/** Where a call of a server can move money. */
const MONEY_HOSTS = ['mcp.stripe.com'];
/** The makers of things whose accounts the house can use. */
const MAKERS = ['api.lifx.com', 'api.smartthings.com'];
/** Where the bots of Telegram are asked (`fake-telegram`). */
const CHATS = ['api.telegram.org'];
/** Who plays a telephone line, and the voices on it, beside those above. */
const PHONES = ['api.telnyx.com', 'generativelanguage.googleapis.com'];
/** The public services that ask for no account (`lookup-answers`). */
const OPEN_SERVICES = [
  ...['api.open-meteo.com', 'geocoding-api.open-meteo.com', 'nominatim.openstreetmap.org'],
  'www.ecb.europa.eu',
  // Papers.
  'arxiv.org',
];

let made: { key: string; cert: string } | null = null;
/** One certificate for all names of a test process, and for this Mac. Its key is gone with the process. */
export function certificate(): { key: string; cert: string } {
  if (made !== null) return made;
  const folder = mkdtempSync(join(tmpdir(), 'xinu-cert-'));
  try {
    const names = [
      ...[...HOSTS, ...SERVICES, ...RELEASE_HOSTS, ...PACKAGE_HOSTS, ...SIGN_INS, ...MAKERS],
      ...[...OPEN_SERVICES, ...CHATS, ...GITHUB_HOSTS, ...ISSUE_HOSTS, ...MONEY_HOSTS, ...PHONES],
    ]
      .flatMap((h) => [`DNS:${h}`, `DNS:*.${h}`])
      .join(',')
      .concat(',IP:127.0.0.1');
    const file = (name: string): string => join(folder, name);
    writeFileSync(
      file('config'),
      `[req]\ndistinguished_name=dn\nx509_extensions=ext\nprompt=no\n[dn]\nCN=Fixture web\n[ext]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=${names}\n`,
    );
    execFileSync(
      'openssl',
      [
        ...['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-config', file('config')],
        ...['-keyout', file('key'), '-out', file('cert')],
      ],
      { stdio: 'ignore' },
    );
    made = { key: readFileSync(file('key'), 'utf8'), cert: readFileSync(file('cert'), 'utf8') };
    return made;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Sites of many names over HTTPS on this Mac, for whatever asks through the guarded dialer. It ends with the test. */
export async function startFixtureWeb(t: TestContext): Promise<FixtureWeb> {
  const { key, cert } = certificate();
  const net = new FakeNetwork();
  const names = [
    ...HOSTS.flatMap((h) => [
      h,
      ...['www', 'news', 'shop', 'docs', 'blog', 'a', 'b', 'c'].map((s) => `${s}.${h}`),
    ]),
    ...SERVICES.flatMap((h) => [`api.${h}`, `r.${h}`]),
    ...RELEASE_HOSTS,
    ...PACKAGE_HOSTS,
    ...SIGN_INS,
    ...MAKERS,
    ...OPEN_SERVICES,
    ...CHATS,
    ...GITHUB_HOSTS,
    ...PHONES,
    ...ISSUE_HOSTS,
    ...MONEY_HOSTS,
  ];
  for (const name of names) net.names.set(name, [PUBLIC.a]);
  net.home = () => Promise.resolve([PUBLIC.home]);
  const behaviours = new Map<string, Behaviour>();
  const asked: Asked[] = [];
  const statuses = new WeakMap<Asked, number>();
  const sockets = new Set<Socket>();

  const talks = new Map<string, Parameters<FixtureWeb['onSocket']>[1]>();
  const talkOf = (req: IncomingMessage) => talks.get((req.headers.host ?? '').replace(/:\d+$/, ''));
  const shouldUpgradeCallback = (req: IncomingMessage): boolean => talkOf(req) !== undefined;
  const server = createServer({ key, cert, shouldUpgradeCallback }, (req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (d: Buffer) => parts.push(d));
    req.on('end', () => {
      const host = (req.headers.host ?? '').replace(/:\d+$/, '');
      const path = req.url ?? '/';
      const bytes = Buffer.concat(parts);
      const one: Asked = {
        ...{ host, path, method: req.method ?? '', headers: req.headers },
        ...{ body: bytes.toString('utf8'), bytes },
      };
      asked.push(one);
      const plain = path.replace(/[?#].*$/, '');
      const b = [host + path, host + plain, path, plain, `${host}/*`, host]
        .map((k) => behaviours.get(k))
        .find((x) => x !== undefined);
      const n = asked.filter((x) => x.host === host && x.path.replace(/[?#].*$/, '') === plain).length;
      const said =
        b === undefined ? { status: 404, body: 'not here' } : typeof b === 'function' ? b(n, one) : b;
      void Promise.resolve(said).then((x) => {
        statuses.set(one, x.status ?? 200);
        answer(res, x);
      });
    });
  });
  const upgrades = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket: Socket, head: Buffer) => {
    const fn = talkOf(req);
    if (fn === undefined) return void socket.destroy();
    upgrades.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => undefined);
      fn(ws, req.url ?? '/', req.headers);
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
    s.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen({ host: '127.0.0.1', port: 0 }, resolve));
  const { port } = server.address() as AddressInfo;
  for (const address of Object.values(PUBLIC)) net.places.set(address, port);
  let closed = false;
  const web: FixtureWeb = {
    ...{ identity: { key, cert }, port },
    ...{ net, ca: cert, asked, url: (host, path) => `https://${host}${path}` },
    answered: (one) => statuses.get(one),
    set: (path, b) => void behaviours.set(path, b),
    onSocket: (host, fn) => void talks.set(host, fn),
    hits: (path) =>
      asked.filter((a) => {
        const full = path?.startsWith('/') === true ? a.path : a.host + a.path;
        return path === undefined || full === path || full.replace(/[?#].*$/, '') === path;
      }).length,
    async close() {
      if (closed) return;
      closed = true;
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
  t.after(() => web.close());
  return web;
}

function answer(res: ServerResponse, a: Answer): void {
  if (a.stall === 'start') return;
  if (a.stall === 'gone') return void res.destroy();
  const body = Buffer.from(a.body ?? '');
  res.writeHead(a.status ?? 200, {
    'content-type': a.type ?? 'text/html; charset=utf-8',
    'content-length': String(body.length),
    ...a.headers,
  });
  if (a.stall === undefined) return void res.end(body);
  res.write(body.subarray(0, body.length >> 1), () => {
    if (a.stall === 'cut') res.destroy();
  });
}

/** A page with some words to read. */
export const page = (title: string, ...paragraphs: string[]): string =>
  `<!doctype html><html lang="en"><head><title>${title}</title></head><body><main><h1>${title}</h1>${paragraphs
    .map((p) => `<p>${p}</p>`)
    .join('')}</main></body></html>`;
export const redirect = (to: string, status = 302): Answer => ({ status, headers: { location: to } });
