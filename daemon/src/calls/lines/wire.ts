import type { Duplex } from 'node:stream';
import { connect as secure } from 'node:tls';
import { WebSocket } from 'ws';
import type { GuardedDialer } from '../../web/egress/dialer.ts';

/** One open connection on which both sides speak at any time. */
export interface Wire {
  send(message: string | Uint8Array): void;
  /** Bytes that wait to go out. */
  waiting(): number;
  onMessage(fn: (text: string) => void): void;
  /** Once, however it ended. */
  onClose(fn: () => void): void;
  close(): void;
}
export type OpenWire = (o: {
  url: URL;
  headers: Record<string, string>;
  /** Whose key goes out with it, for the log of what goes out. */
  credentialId: string;
  signal: AbortSignal;
}) => Promise<Wire>;

const HTTPS = 443;
/** No message of a voice or of a line is as large. */
const MOST_BYTES = 4 * 1024 * 1024;

export function wireOf(ws: WebSocket): Wire {
  let isOver = false;
  const enders: (() => void)[] = [];
  ws.on('close', () => {
    isOver = true;
    for (const end of enders.splice(0)) end();
  });
  // What went wrong is followed by the close.
  ws.on('error', () => ws.terminate());
  return {
    send: (message) => void (ws.readyState === ws.OPEN && ws.send(message)),
    waiting: () => ws.bufferedAmount,
    onMessage: (fn) =>
      void ws.on('message', (data) => {
        const all = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer);
        fn(all.toString('utf8'));
      }),
    onClose: (fn) => void (isOver ? fn() : enders.push(fn)),
    close: () => ws.close(),
  };
}

/** Out by the same guarded way as every request. `ca`: for tests, whose sites have certificates that nobody else knows. */
export const wiresBy =
  (dialer: () => GuardedDialer, ca?: string): OpenWire =>
  async ({ url, headers, credentialId, signal }) => {
    if (url.protocol !== 'wss:') throw new Error('only wss is opened');
    const host = url.hostname;
    const port = url.port === '' ? HTTPS : Number(url.port);
    const socket = await dialer().connect(host, port, { client: 'fetch', credentialId, signal });
    const tls: Duplex = secure({
      ...{ socket, servername: host, ALPNProtocols: ['http/1.1'] },
      ...(ca === undefined ? {} : { ca }),
    });
    const { promise, resolve, reject } = Promise.withResolvers<Wire>();
    socket.on('error', reject);
    const ws = new WebSocket(url, {
      ...{ headers, maxPayload: MOST_BYTES, followRedirects: false, perMessageDeflate: false },
      createConnection: () => tls,
    });
    const stop = (): void => ws.terminate();
    signal.addEventListener('abort', stop, { once: true });
    ws.on('close', () => signal.removeEventListener('abort', stop));
    ws.once('error', reject);
    ws.once('close', () => reject(new Error('the service closed the connection')));
    ws.once('open', () => resolve(wireOf(ws)));
    return promise;
  };
