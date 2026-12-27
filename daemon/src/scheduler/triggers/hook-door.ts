import { type IncomingMessage, type Server, type ServerResponse, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { Clock } from '../../ports.ts';
import { type HookHead, type HookReply, NOT_ACCEPTED, headOf } from './hooks.ts';

const HERE = '127.0.0.1';
const MOST_BYTES = 256 * 1024;
const HEAD_MS = 5000;
/** For a whole call, so that nobody holds the door open. */
const CALL_MS = 10_000;
const LOOK_MS = 2000;
const MOST_AT_ONCE = 16;
const AGAIN_MS = 60_000;
const TOO_LARGE: HookReply = {
  status: 413,
  body: { code: 'too_large', message: 'a call holds 256 KB at most' },
};
const NOT_HERE: HookReply = { status: 404, body: { code: 'not_found', message: 'nothing is here' } };

interface DoorParts {
  /** Null: nobody can call here, and it stays shut. */
  port: number | null;
  clock: Clock;
  log: () => Logger;
  take: (hook: string, head: HookHead, body: Buffer) => Promise<HookReply>;
}

/**
 * The way in for other programs on this Mac, and for a way from outside that the owner runs themself (R-351). It is open
 * only while a hook is switched on, and leads to nothing else: not to the gateway, and nothing of the link leads here.
 */
export class HookDoor {
  readonly #o: DoorParts;
  #server: Server | null = null;
  #turn: Promise<void> = Promise.resolve();
  #again: { cancel(): void } | null = null;
  #wanted = false;
  /** Why it is not open although it should be. */
  problem: string | null = null;

  constructor(o: DoorParts) {
    this.#o = o;
  }

  addressOf(hook: string): string {
    const port = (this.#server?.address() as AddressInfo | null)?.port ?? this.#o.port ?? 0;
    return `http://${HERE}:${port}/v1/hooks/${hook}`;
  }

  /** Opens or closes it, one after the other. Resolves when it is so, or `problem` says why not. */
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
      {
        ...{ headersTimeout: HEAD_MS, requestTimeout: CALL_MS, connectionsCheckingInterval: LOOK_MS },
        ...{ maxHeaderSize: 8 * 1024, keepAlive: false },
      },
      (req, res) => void this.#one(req, res),
    );
    server.maxConnections = MOST_AT_ONCE;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    server.once('error', reject);
    try {
      server.listen({ port: this.#o.port, host: HERE }, resolve);
      await promise;
      server.on('error', (e) => this.#o.log().error('hooks.door', e));
      this.#server = server;
      this.problem = null;
    } catch (e) {
      if (this.problem === null) this.#o.log().error('hooks.door', e, { port: this.#o.port });
      this.problem = (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'port_taken' : 'not_open';
      this.#again = this.#o.clock.setTimer(AGAIN_MS, () => void this.set(this.#wanted));
    }
  }
  async #close(): Promise<void> {
    this.#again?.cancel();
    this.#again = null;
    this.problem = null;
    const server = this.#server;
    this.#server = null;
    if (server === null) return;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  async #one(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let reply: HookReply;
    try {
      reply = await this.#reply(req);
    } catch (e) {
      // The caller went away in the middle, and hears nothing any more.
      if (req.destroyed && !req.complete) return void res.destroy();
      this.#o.log().error('hooks.call', e);
      reply = { status: 500, body: { code: 'tool_failed', message: 'something went wrong' } };
    }
    const { status, body } = reply;
    const isLater = status === 429 || status === 503;
    res.writeHead(status, {
      ...{ 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' },
      ...(isLater ? { 'retry-after': '60' } : {}),
    });
    res.end(JSON.stringify(body));
  }

  /** All that can be refused without the body is refused before it (rule 41). */
  async #reply(req: IncomingMessage): Promise<HookReply> {
    const hook = /^\/v1\/hooks\/([a-z0-9][a-z0-9-]{0,63})$/.exec(req.url ?? '')?.[1];
    if (hook === undefined || req.method !== 'POST') return NOT_HERE;
    // Only a page in a browser says where it comes from, and no page calls here.
    if (req.headers.origin !== undefined) return NOT_ACCEPTED;
    const said = (name: string): string | undefined => {
      const v = req.headers[name.toLowerCase()];
      return typeof v === 'string' ? v : undefined;
    };
    const head = headOf(said, this.#o.clock.now());
    if (head === null) return NOT_ACCEPTED;
    if (Number(req.headers['content-length'] ?? 0) > MOST_BYTES) return TOO_LARGE;
    const parts: Buffer[] = [];
    let size = 0;
    // The answer goes out on the same connection, so that stays when the rest is not read.
    for await (const part of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
      size += part.length;
      if (size > MOST_BYTES) return TOO_LARGE;
      parts.push(part);
    }
    return this.#o.take(hook, head, Buffer.concat(parts));
  }

  /** Throws when nobody can come in now. It opens right after the commit that calls for it, so that is waited for. */
  async requireOpen(): Promise<void> {
    await this.#turn;
    if (this.#server === null)
      throw new XinuError('conflict', 'the way in for other programs is not open', {
        reason: this.problem ?? 'not_open',
      });
  }
}
