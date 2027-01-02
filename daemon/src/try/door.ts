import {
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
  createServer,
} from 'node:http';
import type { Server } from 'node:net';
import { XinuError, errorFields } from '../errors.ts';
import { readBody } from '../gateway/body.ts';
import { serveAt } from '../gateway/link.ts';
import type { Logger } from '../log.ts';
import type { AttemptGate, Bill, ContextPolicy, ModelClient, ModelEvent } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { type Asked, MAX_ASKED, comesBack, rebuilt } from './asked.ts';

/** What the models of one try-out may cost, in millionths of a dollar (R-569). */
export const LIMIT_MICRO = 1_000_000;
/** So many questions are open at once. */
const MOST = 4;
const QUIET_MS = 10_000;
/** After a model has said that it is asked too much, or that nothing is left, the try-out leaves it alone for so long. */
const REST_MS = 60_000;
const TIRED: readonly unknown[] = ['provider_capacity', 'provider_quota', 'provider_auth'];

/** What a try-out has cost, and what the questions under way may still cost at most. */
export interface Spent {
  spentMicro: number;
  heldMicro: number;
}
export interface DoorParts {
  /** Its socket, which is all that the try-out can open. */
  path: string;
  clock: Clock;
  log: () => Logger;
  client: () => ModelClient;
  /** Why no model is asked now, in words for the owner; null when one is. */
  shut: () => string | null;
  /** The spaces whose rules every question is held to, whatever it says of itself. */
  spaces: () => readonly string[];
  /** Kept on the disk when `write` returns. */
  spent: { read: () => Spent; write: (s: Spent) => void };
}

/** Holds each request to what is left of the limit. What it may cost is written down before it goes out. */
class DoorGate {
  readonly #p: DoorParts;
  readonly #held = new Map<string, number>();
  #next = 0;

  constructor(p: DoorParts) {
    this.#p = p;
  }
  /**
   * For one question. Through an object by which a bill could not be written down nobody is asked again (`AttemptGate`);
   * here that bill stays held in full, so the next question may be asked.
   */
  forOne(): AttemptGate {
    return { ratio: () => null, before: (o) => this.before(o), after: (id, bill) => this.after(id, bill) };
  }
  /** Asked before every attempt, so a pause also ends the way to the next model. */
  // eslint-disable-next-line @typescript-eslint/require-await -- a no comes as a promise too
  async before({ worstCaseMicro }: { worstCaseMicro: number }): Promise<string> {
    mustBeOpen(this.#p.shut());
    const { spentMicro } = this.#p.spent.read();
    if (spentMicro + this.#sum() + worstCaseMicro > LIMIT_MICRO)
      throw new XinuError(
        'out_of_budget',
        'what the models of a try-out may cost is used up, which is 1 dollar',
      );
    const ticket = String((this.#next += 1));
    this.#held.set(ticket, worstCaseMicro);
    try {
      this.#p.spent.write({ spentMicro, heldMicro: this.#sum() });
    } catch (e) {
      this.#held.delete(ticket);
      throw e;
    }
    return ticket;
  }
  // eslint-disable-next-line @typescript-eslint/require-await -- as `before`
  async after(ticket: string, bill: Bill | null): Promise<void> {
    // Null: it never went out. The cost of one that broke off is in its bill, in full.
    const held = this.#held.get(ticket);
    if (held === undefined) return;
    const { spentMicro } = this.#p.spent.read();
    this.#p.spent.write({ spentMicro: spentMicro + (bill?.costMicro ?? 0), heldMicro: this.#sum() - held });
    // Only now: a bill that could not be written stays held, here and on the disk, and counts in full.
    this.#held.delete(ticket);
  }
  #sum(): number {
    return [...this.#held.values()].reduce((a, b) => a + b, 0);
  }
}

function mustBeOpen(why: string | null): void {
  if (why !== null) throw new XinuError('provider_not_allowed', why);
}

/**
 * What a question may say of itself makes it stricter and never looser: the build that asks may be one that nobody knows yet.
 * So it is always private, never for everybody, and held to the rules of every space that has something in the copy.
 */
export const strictest = (said: ContextPolicy, spaces: readonly string[]): ContextPolicy => ({
  spaces: [...new Set([...said.spaces, ...spaces])],
  dataClass: said.dataClass === 'public' ? 'personal' : said.dataClass,
  private: true,
  health: said.health,
});

const failed = (e: unknown): ModelEvent => {
  const known = e instanceof XinuError;
  return {
    ...{ type: 'error', code: known ? e.code : 'provider_error', retryable: false, hadOutput: false },
    detail: known ? e.message : 'the question could not be asked',
  };
};

/**
 * The one door of a try-out (rule 46), on the side of the real daemon: a socket that takes a question for a model that
 * the owner uses already, and gives the answer line by line. It leads nowhere else.
 */
export class Door {
  readonly #p: DoorParts;
  readonly #gate: DoorGate;
  readonly #http: HttpServer;
  readonly #open = new Set<AbortController>();
  #server: Server | null = null;
  #restsUntil = 0;

  constructor(p: DoorParts) {
    this.#p = p;
    this.#gate = new DoorGate(p);
    this.#http = createServer((req, res) => {
      this.#take(req, res).catch((e: unknown) => {
        p.log().error('try.door', e);
        res.destroy();
      });
    });
  }

  async listen(): Promise<void> {
    this.#server = await serveAt(
      this.#p.path,
      (c) => void this.#http.emit('connection', c),
      (e) => this.#p.log().error('try.door', e),
    );
  }
  /** Ends every question under way, such as when the owner pauses everything. The next ones are asked by `shut`. */
  quiet(): void {
    for (const one of this.#open) one.abort();
  }
  close(): void {
    this.#server?.close();
    this.#server = null;
    this.quiet();
    this.#http.closeAllConnections();
  }

  async #take(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const stop = new AbortController();
    res.once('close', () => stop.abort());
    const say = (e: ModelEvent): void => void res.write(`${JSON.stringify(e)}\n`);
    try {
      const asked = await this.#read(req);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      mustBeOpen(this.#p.shut());
      if (this.#open.size >= MOST) throw new XinuError('provider_capacity', 'too many questions at once');
      if (this.#p.clock.elapsed() < this.#restsUntil)
        throw new XinuError(
          'provider_capacity',
          'the model needs a rest, and the try-out waits for a minute',
        );
      this.#open.add(stop);
      const policy = strictest(asked.policy, this.#p.spaces());
      const wants = { ...asked, policy, attempts: this.#gate.forOne(), aside: true } as const;
      for await (const e of this.#p.client().stream(wants, stop.signal)) {
        if (e.type === 'error') {
          this.#p.log().info('try.not_asked', { error: e.code });
          if (TIRED.includes(e.code)) this.#restsUntil = this.#p.clock.elapsed() + REST_MS;
        }
        // It goes on to its end, so that its cost is known, but nobody hears it any more.
        if (comesBack(e) && !stop.signal.aborted) say(e);
      }
    } catch (e) {
      if (stop.signal.aborted) return;
      this.#p.log().info('try.not_asked', { error: errorFields(e).error });
      say(failed(e));
    } finally {
      this.#open.delete(stop);
      res.end();
    }
  }

  async #read(req: IncomingMessage): Promise<Asked> {
    const parts: Uint8Array[] = [];
    for await (const part of readBody(req, this.#p.clock, { maxBytes: MAX_ASKED, quietMs: QUIET_MS }))
      parts.push(part);
    let v: unknown;
    try {
      v = JSON.parse(Buffer.concat(parts).toString());
    } catch {
      // The cause would quote what was asked.
      throw new XinuError('invalid_argument', 'a question of the try-out cannot be read');
    }
    return rebuilt(v);
  }
}
