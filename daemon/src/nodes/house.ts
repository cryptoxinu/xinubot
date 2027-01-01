import { Duplex } from 'node:stream';
import type { NetworkSeen } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Channel, HostSide, Seen } from '../house/ports.ts';
import type { Logger } from '../log.ts';
import { type NodeSession, offline } from './session.ts';

/** What the house has said and nobody has read yet. A program that floods us loses its line. */
const MOST_UNREAD = 4 * 1024 * 1024;

interface Run {
  number: number;
  stream: Duplex;
  allowed(): boolean;
  end(): void;
}
/**
 * What Xinu Host is for the house of the server, a further Mac is for the one in which it stands: it says in which network
 * it is, and starts `xinu-house` there. The lines of that program go over the line of the Mac as they are.
 */
export class NodeHouse implements HostSide {
  readonly #log: () => Logger;
  /** The line, once the Mac has said that it can be there for a house and its switch for it is on. */
  readonly #session: () => NodeSession | null;
  readonly #isSigned: (mark: string) => boolean;
  #tell: (m: Seen) => void = () => undefined;
  #seen: Seen = null;
  #run: Run | null = null;
  #number = 0;

  constructor(o: {
    session: () => NodeSession | null;
    /** Whether the owner has signed that this Mac may be there for the house with this network. */
    isSigned: (mark: string) => boolean;
    log: () => Logger;
  }) {
    this.#session = o.session;
    this.#isSigned = o.isSigned;
    this.#log = o.log;
  }

  /** The network it stands in, as it said last. Null while it is away. */
  get seen(): Seen {
    return this.#seen;
  }

  onMark(fn: (m: Seen) => void): void {
    this.#tell = fn;
    fn(this.#seen);
  }

  async mark(): Promise<Seen> {
    const session = this.#session();
    if (session === null) return this.#is(null);
    try {
      const seen = seenIn(await session.call('node.house_mark', {}));
      return this.#session() === session ? this.#is(seen) : this.#seen;
    } catch (e) {
      this.#log().error('node.house_mark', e);
      // A line that ended is a Mac that is away; a Mac that is there and does not say it is asked again by the house.
      return this.#is(this.#session() === session ? 'unknown' : null);
    }
  }
  #is(seen: Seen): Seen {
    this.#seen = seen;
    return seen;
  }

  /** It came back, or can be there for a house from now on. */
  async came(): Promise<void> {
    this.#tell(await this.mark());
  }
  /** It says this again every few seconds, so that a line that has died is noticed. True: it stands elsewhere now. */
  moved(said: NetworkSeen): boolean {
    if (this.#session() === null) return false;
    const [before, seen] = [placeIn(this.#seen), seenIn(said)];
    this.#is(seen);
    if (placeIn(seen) === before) return false;
    this.#tell(seen);
    return true;
  }
  /** Its line has ended, or it does this no more. The house is told that first, so that it does not try again meanwhile. */
  left(): void {
    if (this.#seen !== null) this.#tell(this.#is(null));
    this.#run?.end();
  }

  async start(mark: string): Promise<Channel> {
    const session = this.#session();
    if (session === null) throw offline();
    if (!this.#isSigned(mark))
      throw new XinuError('policy_blocked', 'the owner has not allowed that Mac to be there for this house');
    this.#run?.end();
    const run = this.#open(session, mark);
    this.#run = run;
    try {
      await session.call('node.house_start', { run: run.number, mark });
    } catch (e) {
      run.end();
      throw e;
    }
    if (!run.allowed()) {
      run.end();
      throw offline();
    }
    return { stream: run.stream, onEnd: (fn) => void run.stream.once('close', fn) };
  }

  check(): void {
    if (this.#run !== null && !this.#run.allowed()) this.#run.end();
  }

  #open(session: NodeSession, mark: string): Run {
    const number = ++this.#number;
    let rest = '';
    const stream = new Duplex({
      decodeStrings: false,
      defaultEncoding: 'utf8',
      read: () => undefined,
      write: (chunk: unknown, _, done) => {
        const lines = (rest + String(chunk)).split('\n');
        rest = lines.pop() ?? '';
        try {
          for (const line of lines) {
            if (!run.allowed()) {
              run.end();
              return done(offline());
            }
            session.tell('node.house_say', { run: number, line });
          }
          done();
        } catch (e) {
          done(e as Error);
        }
      },
    });
    // An end with an error is an end: its "close" comes all the same.
    stream.on('error', () => undefined);
    const run: Run = {
      ...{ number, stream },
      allowed: () =>
        this.#run === run &&
        this.#session() === session &&
        this.#isSigned(mark) &&
        placeIn(this.#seen) === mark,
      end: () => {
        if (this.#run === run) this.#run = null;
        stream.destroy();
      },
    };
    return run;
  }

  said({ run, line }: { run: number; line: string }): void {
    const now = this.#run;
    if (now?.number !== run || now.stream.destroyed) return;
    if (now.stream.readableLength > MOST_UNREAD) {
      this.#log().info('node.house_floods');
      return now.end();
    }
    now.stream.push(`${line}\n`);
  }
  ended({ run }: { run: number }): void {
    if (this.#run?.number === run) this.#run.end();
  }

  async stop(): Promise<void> {
    this.#run?.end();
    // A Mac whose line has ended has ended the program by itself.
    await this.#session()?.call('node.house_stop', {});
  }
}

const seenIn = ({ mark, unknown }: NetworkSeen): Seen => (unknown === true ? 'unknown' : (mark ?? null));
/** Of one place each word is an object of its own. */
const placeIn = (seen: Seen): string | null => (seen === null || seen === 'unknown' ? seen : seen.mark);
