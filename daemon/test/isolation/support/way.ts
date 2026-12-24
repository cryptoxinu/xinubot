/**
 * Loaded before the daemon of an installation under test: the internet as this installation sees it. The names of the
 * examples have a public address, behind which its own site on this Mac stands. The product is not changed for it, so its
 * own checks judge the name and the address. Whatever else is not on this Mac cannot be reached.
 */
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import net, { type TcpNetConnectOpts } from 'node:net';

const { searchParams } = new URL(import.meta.url);
const site = Number(searchParams.get('port'));
const address = searchParams.get('address') ?? '';
const real = net.connect;

const refused = (what: string): Error => new Error(`${what} is not in the internet of this test`);
Object.assign(dns, {
  lookup: (host: string) =>
    /(^|\.)example\.(com|org|net)$/.test(host)
      ? Promise.resolve([{ address, family: 4 }])
      : Promise.reject(refused(host)),
});
Object.assign(net, {
  connect: (...args: unknown[]) => {
    const [to] = args as [TcpNetConnectOpts];
    if (typeof to === 'object' && to.host === address) return real({ host: '127.0.0.1', port: site });
    if (typeof to === 'object' && to.host !== undefined && !['127.0.0.1', 'localhost'].includes(to.host))
      throw refused(to.host);
    return (real as (...a: unknown[]) => net.Socket)(...args);
  },
});
syncBuiltinESMExports();
