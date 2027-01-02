import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer } from 'ws';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import type { Heads } from './carrier.ts';
import { type Wire, wireOf } from './wire.ts';

const HERE = '127.0.0.1';
const MOST_BYTES = 64 * 1024;
const HEAD_MS = 5000;
const CALL_MS = 10_000;
const AGAIN_MS = 60_000;
/** The calls that can run at a time, each with the telephone of the owner beside it, and what is told of them. */
const MOST_AT_ONCE = 32;
const PATH = '/v1/phone';
const EVENTS = `${PATH}/events`;
const SOUND = `${PATH}/sound`;

export interface DoorParts {
  /** Null: nobody can come in here, and it stays shut. */
  port: number | null;
  clock: Clock;
  log: () => Logger;
  /** Something that the service tells. False: it is not from the service. */
  told(o: { heads: Heads; body: string }): boolean;
  /** Whether it is the service that opens this connection, before anything of it is taken. */
  mayEnter(o: { heads: Heads; url: string }): boolean;
  enters(wire: Wire): void;
}

/**
 * The way in for the phone service, and for nothing else: what it tells of a call, and the sound of one. It listens on this
 * Mac alone, and the owner's own way from outside leads to it (R-351). Each message has to carry the signature of the
 * service. It is open only while a phone service is connected.
 */
export class PhoneDoor {
  readonly #o: DoorParts;
  readonly #sockets = new WebSocketServer({
    ...{ noServer: true, perMessageDeflate: false, clientTracking: false, maxPayload: MOST_BYTES },
  });
  #server: Server | null = null;
  #turn: Promise<void> = Promise.resolve();
  #again: { cancel(): void } | null = null;
  #wanted = false;
  /** By which address the owner's way from outside leads here. */
  #outside: URL | null = null;

  constructor(o: DoorParts) {
    this.#o = o;
  }
  /** Where it listens, once it does. */
  get port(): number | null {
    return (this.#server?.address() as AddressInfo | null)?.port ?? null;
  }
  /** What the service is told, by the address that leads here. */
  meets(outside: URL): { sound: string; events: string } {
    this.#outside = outside;
    return { sound: `wss://${outside.host}${SOUND}`, events: `https://${outside.host}${EVENTS}` };
  }

  /** Opens or closes it, one after the other. */
  set(wanted: boolean): Promise<void> {
    this.#wanted = wanted;
    this.#turn = this.#turn.then(() => (this.#wanted ? this.#open() : this.#close()));
    return this.#turn;
  }
  async #open(): Promise<void> {
    if (this.#server !== null || this.#o.port === null) return;
    this.#again?.cancel();
    this.#again = null;
    const server = createServer(
      { headersTimeout: HEAD_MS, requestTimeout: CALL_MS, maxHeaderSize: 8 * 1024, keepAlive: false },
      (req, res) => void this.#one(req, res),
    );
    server.maxConnections = MOST_AT_ONCE;
    server.on('upgrade', (req, socket, head) => this.#enters(req, socket, head));
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    server.once('error', reject);
    try {
      server.listen({ port: this.#o.port, host: HERE }, resolve);
      await promise;
      server.on('error', (e) => this.#o.log().error('calls.door', e));
      this.#server = server;
    } catch (e) {
      this.#o.log().error('calls.door', e, { port: this.#o.port });
      this.#again = this.#o.clock.setTimer(AGAIN_MS, () => void this.set(this.#wanted));
    }
  }
  async #close(): Promise<void> {
    this.#again?.cancel();
    this.#again = null;
    const server = this.#server;
    this.#server = null;
    if (server === null) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  async #one(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const end = (status: number): void => void res.writeHead(status, { connection: 'close' }).end();
    try {
      if (req.url !== EVENTS || req.method !== 'POST') return end(404);
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        size += part.length;
        if (size > MOST_BYTES) return end(413);
        parts.push(part);
      }
      end(this.#o.told({ heads: req.headers, body: Buffer.concat(parts).toString('utf8') }) ? 200 : 403);
    } catch (e) {
      if (req.destroyed && !req.complete) return void res.destroy();
      this.#o.log().error('calls.told', e);
      end(500);
    }
  }
  #enters(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on('error', () => socket.destroy());
    const outside = this.#outside;
    const isOurs = req.url === SOUND && outside !== null;
    // It is refused before a word is taken, so nobody from outside holds a connection open.
    if (!isOurs || !this.#o.mayEnter({ heads: req.headers, url: `wss://${outside.host}${SOUND}` }))
      return void socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\n\r\n');
    this.#sockets.handleUpgrade(req, socket, head, (ws) => this.#o.enters(wireOf(ws)));
  }
}
