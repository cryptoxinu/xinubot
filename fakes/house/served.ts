import { type IncomingHttpHeaders, type RequestListener, type Server, createServer } from 'node:http';
import { createServer as createSealed } from 'node:https';
import type { AddressInfo } from 'node:net';

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
export type JsonObject = { [k: string]: Json };
export interface Told {
  status: number;
  /** A text goes out as it is. */
  body: Json;
  /** In the place of `body`: a picture. */
  bytes?: Uint8Array;
}
export interface Request {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  text: string;
}

/** A thing that answers over HTTP at a port of its own, or over TLS with the certificate that is given. */
export class Served {
  #server: Server | null = null;

  async on(
    answer: (q: Request) => Told,
    own?: { key: string; cert: string },
    type = 'application/json',
  ): Promise<number> {
    const hears: RequestListener = (q, r) => {
      const read: Buffer[] = [];
      q.on('data', (part: Buffer) => read.push(part));
      q.on('end', () => {
        const text = Buffer.concat(read).toString('utf8');
        const { status, body, bytes } = answer({
          method: q.method ?? '',
          path: q.url ?? '',
          headers: q.headers,
          text,
        });
        r.writeHead(status, { 'content-type': bytes === undefined ? type : 'image/jpeg' }).end(
          bytes ?? (typeof body === 'string' ? body : JSON.stringify(body)),
        );
      });
    };
    const server = own === undefined ? createServer(hears) : createSealed(own, hears);
    // Whoever does not like its certificate hangs up.
    server.on('tlsClientError', () => undefined);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    this.#server = server;
    return (server.address() as AddressInfo).port;
  }
  /** The plug is pulled. */
  off = async (): Promise<void> => {
    const server = this.#server;
    this.#server = null;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
}
