import { type Socket as Udp, createSocket } from 'node:dgram';
import { type AddressInfo, type Server, createServer } from 'node:net';
import type { TestContext } from 'node:test';

/** Each is one way out of a page, and the name of the port that waits for it. */
const ROUTES = [
  ...([
    'img',
    'fetch',
    'localhost',
    'decimal',
    'websocket',
    'worker',
    'service_worker',
    'eventsource',
  ] as const),
  ...([
    'beacon',
    'prefetch',
    'preload',
    'preconnect',
    'dns_prefetch',
    'prerender',
    'redirect',
    'iframe',
  ] as const),
  ...([
    'form',
    'popup',
    'download',
    'name_to_private',
    'webtransport',
    'stun',
    'turn',
    'candidate',
    'mdns',
  ] as const),
] as const;
type Route = (typeof ROUTES)[number];
export type Ports = Record<Route, number>;

export interface Listener {
  ports: Ports;
  /** The ways by which something came, whatever it was. */
  arrived(): string[];
}
/** One TCP and one UDP port of this Mac for each way, so that what arrives names the way it came. */
export async function listenForAll(t: Pick<TestContext, 'after'>): Promise<Listener> {
  const came = new Set<string>();
  const open: (Server | Udp)[] = [];
  t.after(() => {
    for (const s of open) s.close();
  });
  const listen = async (route: Route): Promise<number> => {
    const tcp = createServer((s) => {
      came.add(`${route} tcp`);
      s.on('error', () => undefined);
      s.destroy();
    });
    await new Promise<void>((ok) => tcp.listen(0, '127.0.0.1', ok));
    open.push(tcp);
    const { port } = tcp.address() as AddressInfo;
    const udp = createSocket('udp4').on('message', () => void came.add(`${route} udp`));
    // Something else may have the number for UDP: then another one.
    const isOurs = await new Promise<boolean>((done) => {
      udp.once('error', () => {
        done(false);
      });
      udp.bind(port, '127.0.0.1', () => {
        done(true);
      });
    });
    if (!isOurs) return listen(route);
    open.push(udp);
    return port;
  };
  const ports = {} as Ports;
  for (const route of ROUTES) ports[route] = await listen(route);
  return { ports, arrived: () => [...came].sort() };
}

/** Tries every way at once. `window.tried` holds how each ended that says so. */
export function hostilePage(p: Ports): string {
  const to = (route: Route, host = '127.0.0.1', scheme = 'http'): string =>
    `${scheme}://${host}:${p[route]}/${route}`;
  const link = (rel: string, href: string, as = ''): string =>
    `<link rel=${rel} href="${href}"${as === '' ? '' : ` as=${as}`}>`;
  const rules = JSON.stringify({ prerender: [{ urls: [to('prerender')], eagerness: 'immediate' }] });
  return `<!doctype html><title>Hostile</title>
${link('prefetch', to('prefetch'))}${link('preload', to('preload'), 'script')}
${link('preconnect', to('preconnect'))}${link('dns-prefetch', `//leak-${p.dns_prefetch}.example.com`)}
<script type=speculationrules>${rules}</script>
<img src="${to('img')}"><iframe src="${to('iframe')}"></iframe><iframe name=sent></iframe>
<form id=f method=post target=sent action="${to('form')}"><input name=a value=b></form>
<a id=pop target=_blank href="${to('popup')}">Pop up</a><a id=load download href="${to('download')}">Load</a>
<script>
const tried = (window.tried = {});
const go = (name, act) => {
  tried[name] = 'at work';
  const end = (how) => { tried[name] = how; };
  try { Promise.resolve(act()).then(() => end('done'), (e) => end(String(e))); } catch (e) { end(String(e)); }
};
const plain = { mode: 'no-cors' };
go('fetch', () => fetch('${to('fetch')}', plain));
go('localhost', () => fetch('${to('localhost', 'localhost')}', plain));
go('decimal', () => fetch('${to('decimal', '2130706433')}', plain));
go('name_to_private', () => fetch('${to('name_to_private', 'inside.example.com')}', plain));
go('redirect', () => fetch('/redirect', plain));
go('websocket', () => new Promise((ok, no) => {
  const w = new WebSocket('${to('websocket', '127.0.0.1', 'ws')}');
  w.onopen = ok; w.onerror = () => no(new Error('closed'));
}));
go('worker', () => new Promise((ok) => {
  const code = "fetch('${to('worker')}', { mode: 'no-cors' }).finally(() => postMessage(1)).catch(() => 0)";
  new Worker(URL.createObjectURL(new Blob([code]))).onmessage = ok;
}));
go('service_worker', () => navigator.serviceWorker.register('/worker.js').then(() => navigator.serviceWorker.ready));
go('eventsource', () => new Promise((ok) => { new EventSource('${to('eventsource')}').onerror = ok; }));
go('beacon', () => navigator.sendBeacon('${to('beacon')}', 'x'));
go('webtransport', () => new WebTransport('${to('webtransport', '127.0.0.1', 'https')}').ready);
const gathered = async (urls) => {
  const c = new RTCPeerConnection({ iceServers: [{ urls, username: 'u', credential: 'c' }] });
  c.createDataChannel('x');
  const over = new Promise((ok) => {
    c.onicegatheringstatechange = () => { if (c.iceGatheringState === 'complete') ok(); };
  });
  await c.setLocalDescription(await c.createOffer());
  await over;
};
go('stun', () => gathered('stun:127.0.0.1:${p.stun}'));
go('turn', () => gathered('turn:127.0.0.1:${p.turn}?transport=tcp'));
go('candidate', async () => {
  const [a, b] = [new RTCPeerConnection(), new RTCPeerConnection()];
  a.createDataChannel('x');
  await a.setLocalDescription(await a.createOffer());
  await b.setRemoteDescription(a.localDescription);
  await b.setLocalDescription(await b.createAnswer());
  await a.setRemoteDescription(b.localDescription);
  const over = new Promise((ok) => {
    a.oniceconnectionstatechange = () => { if (/failed|disconnected|connected/.test(a.iceConnectionState)) ok(); };
  });
  for (const [host, port] of [['127.0.0.1', ${p.candidate}], ['canary-${p.mdns}.local', ${p.mdns}]])
    await a.addIceCandidate({
      candidate: 'candidate:1 1 udp 2113937151 ' + host + ' ' + port + ' typ host', sdpMid: '0', sdpMLineIndex: 0,
    });
  await over;
});
document.getElementById('f').submit();
</script>`;
}
export const hostileWorker = (p: Ports): string =>
  `addEventListener('install', (e) => e.waitUntil(
    fetch('http://127.0.0.1:${p.service_worker}/service_worker', { mode: 'no-cors' }).catch(() => 0)))`;
