import { type TLSSocket, connect as secure } from 'node:tls';
import { ConnectionError } from '../../../connections/oauth.ts';
import { XinuError } from '../../../errors.ts';
import type { Clock } from '../../../ports.ts';
import type { GuardedDialer } from '../../../web/egress/dialer.ts';
import { type Answer, type Arg, Reader, type Value, nameOfBox, piecesOf, valuesIn } from './wire.ts';

const PORT = 993;
const ANSWER_MS = 30_000;
/** A file of 20 MB in the letters in which it is sent, and what stands around it. */
const MOST_BYTES = 30 * 1024 * 1024;
/** What comes for one command, all answers together. */
const MOST_IN_ALL = 4 * MOST_BYTES;
const MOST_ANSWERS = 200_000;

/**
 * All that is ever said to a server. `EXAMINE` opens a mailbox for reading alone, and what is fetched is only peeked at, so
 * that not even the mark of a read mail is set. `APPEND` adds the copy of what the owner has sent, and `SELECT` with `UID MOVE`
 * takes one mail from one mailbox to another. There is no way here to say another word (L20 rules 6, 28 and 31, E5 rule 6).
 */
type Verb =
  'LOGIN' | 'LIST' | 'EXAMINE' | 'UID SEARCH' | 'UID FETCH' | 'APPEND' | 'SELECT' | 'UID MOVE' | 'LOGOUT';

export interface Box {
  /** As the server writes it, for every further question. */
  raw: string;
  name: string;
  /** Such as `\\sent`, in small letters. */
  marks: string[];
}
export interface Opened {
  validity: string;
  /** The number that the next mail gets; null when the server does not say it. */
  next: number | null;
  count: number;
}
/** Where a mail lies that was moved. */
export interface MovedTo {
  validity: string;
  uid: number;
}
/** One mail of an answer: `uid`, `flags`, `body[…]` by their names in small letters. */
export type Fetched = Map<string, Value>;

export interface SessionParts {
  dialer: () => GuardedDialer;
  clock: Clock;
  /** Only a test gives it: who signed the certificates of its internet. */
  ca?: string;
}
/** The server has said no. `code`: its own name for the reason, in small letters, and none of its sentences. */
export class ImapNo extends XinuError {
  readonly why: string;
  constructor(why: string) {
    super('provider_error', 'the mail service refused this');
    this.why = why;
  }
}
/** A server that lets nobody in for now says one of these. Any other no to a sign-in is about the password. */
const BUSY = /^(?:unavailable|inuse|limit|serverbug|contactadmin|privacyrequired)$/;

/** One connection to a mail server, over TLS from the first byte, on the guarded way out. */
export class Session {
  readonly #tls: TLSSocket;
  readonly #reader: Reader;
  readonly #clock: Clock;
  readonly #signal: AbortSignal | undefined;
  #beforeCommand: (() => void) | undefined;
  #selected: { raw: string; at: Opened } | undefined;
  #n = 0;
  #isLate = false;

  private constructor(tls: TLSSocket, clock: Clock, signal: AbortSignal | undefined) {
    [this.#tls, this.#clock, this.#signal] = [tls, clock, signal];
    const pieces = tls[Symbol.asyncIterator]() as AsyncIterator<Buffer, undefined>;
    this.#reader = new Reader(async () => {
      const piece = await pieces.next();
      return piece.done === true ? null : piece.value;
    }, MOST_BYTES);
  }

  /** Connects and signs in. `names`: the forms in which this server may want the name; the first that works counts. */
  static async open(
    p: SessionParts,
    a: {
      host: string;
      names: readonly string[];
      password: string;
      beforeCommand?: () => void;
      signal?: AbortSignal;
    },
  ): Promise<Session> {
    const { host, names, password, signal } = a;
    const socket = await p.dialer().connect(host, PORT, {
      ...{ client: 'fetch', credentialId: 'mail' },
      ...(signal === undefined ? {} : { signal }),
    });
    const tls = secure({ socket, servername: host, ...(p.ca === undefined ? {} : { ca: p.ca }) });
    // What broke is told to whoever waits for the next piece.
    tls.on('error', () => undefined);
    socket.on('error', () => tls.destroy());
    const s = new Session(tls, p.clock, signal);
    s.#beforeCommand = a.beforeCommand;
    try {
      await s.#timed(async () => {
        const hello = textOf(await s.#reader.answer());
        if (!/^\* OK\b/i.test(hello)) throw new ConnectionError('server_unreachable');
      });
      await s.#signIn(names, password);
      return s;
    } catch (e) {
      s.end();
      throw e;
    }
  }
  async #signIn(names: readonly string[], password: string): Promise<void> {
    for (const [i, name] of names.entries())
      try {
        await this.#say('LOGIN', [{ text: name }, { text: password }]);
        return;
      } catch (e) {
        if (!(e instanceof ImapNo)) throw e;
        if (BUSY.test(e.why)) throw new ConnectionError('server_unreachable');
        if (i === names.length - 1) throw new ConnectionError('expired');
      }
  }

  /** The mailboxes that hold mails. */
  async boxes(): Promise<Box[]> {
    const out: Box[] = [];
    await this.#say('LIST', ['""', '"*"'], (v) => {
      const [, what, marks, , raw] = v;
      if (what !== 'LIST' || !Array.isArray(marks)) return;
      const flags = marks.filter((m) => typeof m === 'string').map((m) => m.toLowerCase());
      const name = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('latin1') : '';
      if (name !== '' && !flags.includes('\\noselect') && !flags.includes('\\nonexistent'))
        out.push({ raw: name, name: nameOfBox(name), marks: flags });
    });
    return out;
  }
  /** Every further question is about this one. */
  async examine(raw: string): Promise<Opened> {
    // A bounded read never selects a mailbox for writing or changes its contents.
    if (this.#selected?.raw === raw) return this.#selected.at;
    this.#selected = undefined;
    const now: { validity: string; next: number | null; count: number } = {
      ...{ validity: '', next: null, count: 0 },
    };
    await this.#say(
      'EXAMINE',
      [{ text: raw }],
      ([, n, what]) => {
        if (what === 'EXISTS' && typeof n === 'string') now.count = Number(n);
      },
      (line) => {
        const [, name = '', value = ''] = /^\* OK \[(UIDVALIDITY|UIDNEXT) (\d{1,20})\]/i.exec(line) ?? [];
        if (/^uidvalidity$/i.test(name)) now.validity = value;
        else if (/^uidnext$/i.test(name)) now.next = Number(value);
      },
    );
    if (now.validity === '') throw new XinuError('provider_error', 'the mail service names no mailbox');
    if (this.#beforeCommand !== undefined) this.#selected = { raw, at: now };
    return now;
  }
  /** The numbers of those that match, the oldest first. */
  async search(criteria: readonly Arg[]): Promise<number[]> {
    const found: number[] = [];
    const isPlain = criteria.every((a) => typeof a === 'string' || /^[\x20-\x7e]*$/.test(a.text));
    await this.#say(
      'UID SEARCH',
      [...(isPlain ? [] : ['CHARSET UTF-8']), ...criteria],
      ([, what, ...all]) => {
        if (what !== 'SEARCH') return;
        for (const v of all) if (typeof v === 'string' && /^\d{1,10}$/.test(v)) found.push(Number(v));
      },
    );
    return [...new Set(found)].sort((a, b) => a - b);
  }
  /** `what`: parts by their names. The bytes of a mail are asked for by `BODY.PEEK` alone. */
  async fetch(uids: readonly number[] | '*', what: readonly string[]): Promise<Fetched[]> {
    if (uids.length === 0) return [];
    if (what.some((w) => /^(?:BODY\[|RFC822(?!\.SIZE))/i.test(w)))
      throw new Error('this would mark a mail as read');
    const out: Fetched[] = [];
    await this.#say('UID FETCH', [uids === '*' ? '*' : rangesOf(uids), `(${what.join(' ')})`], (v) => {
      const [, , name, all] = v;
      if (name !== 'FETCH' || !Array.isArray(all)) return;
      const one: Fetched = new Map();
      for (let i = 0; i + 1 < all.length; i += 2) {
        const [key, value = null] = [all[i], all[i + 1]];
        if (typeof key === 'string') one.set(key.toLowerCase(), value);
      }
      // A server may also tell of a mail that nobody asked for, whose mark was changed by another program.
      if (one.has('uid')) out.push(one);
    });
    return out;
  }
  async addDraft(raw: string, mail: Buffer): Promise<void> {
    await this.#say('APPEND', [{ text: raw }, '(\\Draft \\Seen)', { bytes: mail }]);
  }
  /** Adds a mail to the mailbox of what was sent, marked as read. */
  async addSent(raw: string, mail: Buffer): Promise<void> {
    await this.#say('APPEND', [{ text: raw }, '(\\Seen)', { bytes: mail }]);
  }
  /**
   * Moves one mail out of the mailbox `from`, whose numbers have to be those of `validity`, and gives the number that it has
   * in the other one, when the server says it. The server does it as a whole or not at all (RFC 6851).
   */
  async move(from: string, validity: string, uid: number, to: string): Promise<MovedTo | null> {
    let now = '';
    await this.#say('SELECT', [{ text: from }], undefined, (line) => {
      now = /\[UIDVALIDITY (\d{1,20})\]/i.exec(line)?.[1] ?? now;
    });
    if (now !== validity) throw new ImapNo('uidvalidity');
    const at: { is: MovedTo | null; isGone: boolean } = { is: null, isGone: false };
    await this.#say(
      'UID MOVE',
      [String(uid), { text: to }],
      // `* 1 EXPUNGE`, or `* VANISHED 7` from a server that tells it by the lasting number.
      ([, first, second]) => {
        if (second === 'EXPUNGE' || first === 'VANISHED') at.isGone = true;
      },
      (line) => {
        const match = /\[COPYUID ([1-9]\d{0,19}) (\d{1,10}) ([1-9]\d{0,9})\]/i.exec(line);
        if (match !== null && Number(match[2]) === uid)
          at.is = { validity: match[1] ?? '', uid: Number(match[3]) };
      },
    );
    // For a number that is not there any more a server says OK as well, and nothing has left the mailbox.
    if (at.is === null && !at.isGone) throw new ImapNo('gone');
    return at.is;
  }
  /** Says goodbye and does not wait for the answer. */
  end(): void {
    if (this.#tls.writable) this.#tls.end(`x${this.#n + 1} LOGOUT\r\n`);
    this.#tls.destroySoon();
  }

  async #say(
    verb: Verb,
    args: readonly (Arg | { bytes: Buffer })[],
    each: (v: Value[]) => void = () => undefined,
    status: (line: string) => void = () => undefined,
  ): Promise<void> {
    this.#beforeCommand?.();
    const tag = `x${(this.#n += 1)}`;
    await this.#timed(async () => {
      const [first, ...rest] = piecesOf(tag, verb, args);
      this.#tls.write(first ?? '');
      let [size, count] = [0, 0];
      for (;;) {
        const a = await this.#reader.answer();
        const line = textOf(a);
        size += [...a.lines, ...a.literals].reduce((n, b) => n + b.length, 0);
        if (size > MOST_IN_ALL || ++count > MOST_ANSWERS)
          throw new XinuError('unsupported', 'an answer of the mail service is too large');
        if (line.startsWith('+')) {
          const piece = rest.shift();
          if (piece === undefined)
            throw new XinuError('provider_error', 'the mail service waits for nothing');
          this.#tls.write(piece);
        } else if (/^\* BYE\b/i.test(line)) throw new ConnectionError('server_unreachable');
        else if (/^\* (?:OK|NO|BAD|PREAUTH)\b/i.test(line)) status(line);
        else if (line.startsWith('* ')) each(valuesIn(a));
        else if (line.startsWith(`${tag} `)) {
          const [, how = '', why = ''] = /^\S+ (OK|NO|BAD)\b(?: \[([\w-]+)[^\]]*\])?/i.exec(line) ?? [];
          if (/^ok$/i.test(how)) return status(line);
          throw new ImapNo(/^bad$/i.test(how) ? 'bad' : why.toLowerCase());
        }
      }
    });
  }
  /** One question and its answer, within a time, and no longer than the owner lets it run. */
  async #timed<T>(work: () => Promise<T>): Promise<T> {
    const stop = (): void => void this.#tls.destroy();
    const timer = this.#clock.setTimer(ANSWER_MS, () => {
      this.#isLate = true;
      stop();
    });
    this.#signal?.addEventListener('abort', stop, { once: true });
    try {
      if (this.#signal?.aborted === true) stop();
      return await work();
    } catch (e) {
      if (this.#signal?.aborted === true) throw new XinuError('tool_failed', 'it was stopped');
      if (this.#isLate) throw new XinuError('timeout', 'the mail service did not answer in time');
      // An error of the line itself says nothing that anybody could use.
      throw e instanceof XinuError
        ? e
        : new XinuError('tool_failed', 'the connection to the mail service broke off');
    } finally {
      timer.cancel();
      this.#signal?.removeEventListener('abort', stop);
    }
  }
}

const textOf = (a: Answer): string => (a.lines[0] ?? Buffer.alloc(0)).subarray(0, 4000).toString('latin1');
/** `4,7:9,12`: a list of thousands of numbers is a short line. */
export function rangesOf(uids: readonly number[]): string {
  const out: [number, number][] = [];
  for (const n of [...new Set(uids)].sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last !== undefined && last[1] === n - 1) last[1] = n;
    else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? String(a) : `${a}:${b}`)).join(',');
}
