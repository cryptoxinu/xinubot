/**
 * Loaded before the daemon of an installation under test: the internet as this installation sees it. The names of the
 * examples, and those of the services whose accounts it connects, have a public address, behind which its own site on this
 * Mac stands. The product is not changed for it, so its
 * own checks judge the name and the address. Whatever else is not on this Mac cannot be reached.
 */
import dns from 'node:dns/promises';
import http2, { type ClientSessionOptions, type SecureClientSessionOptions } from 'node:http2';
import { syncBuiltinESMExports } from 'node:module';
import net, { type TcpNetConnectOpts } from 'node:net';
import tls from 'node:tls';

const { searchParams } = new URL(import.meta.url);
const site = Number(searchParams.get('port'));
const address = searchParams.get('address') ?? '';
const apple = Number(searchParams.get('apple'));
/** Google, Microsoft and Slack as an owner's account meets them: where access is given and renewed, and where its things are. */
const SERVICES = [
  ...['oauth2', 'gmail', 'www', 'sheets'].map((name) => `${name}.googleapis.com`),
  ...['login.microsoftonline.com', 'graph.microsoft.com', 'files.1drv.com', 'files.sharepoint.com'],
  'slack.com',
];
/** A server beside the site: its name, its public address and port, and the port on this Mac behind which it stands. */
type Beside = [name: string, address: string, port: number, here: number];
const beside = JSON.parse(searchParams.get('beside') ?? '[]') as Beside[];
const real = net.connect;
const realHttp2 = http2.connect;

const refused = (what: string): Error => new Error(`${what} is not in the internet of this test`);
Object.assign(dns, {
  lookup: (host: string) => {
    const at =
      /(^|\.)example\.(com|org|net)$/.test(host) || SERVICES.includes(host)
        ? address
        : beside.find(([name]) => name === host)?.[1];
    return at === undefined ? Promise.reject(refused(host)) : Promise.resolve([{ address: at, family: 4 }]);
  },
});
Object.assign(net, {
  connect: (...args: unknown[]) => {
    const [to] = args as [TcpNetConnectOpts];
    if (typeof to === 'object' && to.host === address) return real({ host: '127.0.0.1', port: site });
    const other = beside.find(([, a, port]) => typeof to === 'object' && to.host === a && to.port === port);
    if (other !== undefined) return real({ host: '127.0.0.1', port: other[3] });
    if (typeof to === 'object' && to.host !== undefined && !['127.0.0.1', 'localhost'].includes(to.host))
      throw refused(to.host);
    return (real as (...a: unknown[]) => net.Socket)(...args);
  },
});
Object.assign(http2, {
  connect(origin: string, o: ClientSessionOptions | SecureClientSessionOptions = {}) {
    const { hostname } = new URL(origin);
    if (hostname !== 'api.push.apple.com') throw refused(hostname);
    // Its push service: the name and the certificate are judged as they are anywhere.
    const createConnection = (): net.Socket =>
      tls.connect({ host: '127.0.0.1', port: apple, servername: hostname, ALPNProtocols: ['h2'] });
    return realHttp2(origin, { ...o, createConnection });
  },
});
syncBuiltinESMExports();
