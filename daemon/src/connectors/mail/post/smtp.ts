import type { Socket } from 'node:net';
import { type TLSSocket, connect as secure } from 'node:tls';
import { ConnectionError } from '../../../connections/oauth.ts';
import type { Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import { XinuError } from '../../../errors.ts';
import type { SessionParts } from '../imap/session.ts';
import { type Entered, enteredIn, namesFor } from '../imap/index.ts';
import { mustBeAddress, onTheLine, writtenOut } from '../letter.ts';
import { type Poster, type Submission, type Taken, beforeIt } from './types.ts';

/** Where a mail is handed in, by the server at which it is read. */
export interface Way {
  host: string;
  port: number;
  /** The line is made secret after it stands, as on port 587; else from its first byte. */
  startsPlain: boolean;
}
const at = (host: string, port: 465 | 587): Way => ({ host, port, startsPlain: port === 587 });
const WAYS: Readonly<Record<string, Way>> = {
  'imap.mail.me.com': at('smtp.mail.me.com', 587),
  'imap.fastmail.com': at('smtp.fastmail.com', 465),
  'imap.mail.yahoo.com': at('smtp.mail.yahoo.com', 465),
  'imap.aol.com': at('smtp.aol.com', 465),
  'imap.gmx.net': at('mail.gmx.net', 587),
  'imap.web.de': at('smtp.web.de', 587),
};
/** Null for a server of which nobody has said where it takes mail in. */
export const wayOut = (imapHost: string): Way | null => WAYS[imapHost] ?? null;

const STEP_MS = 20_000;
const MOST_LINE = 8 * 1024;
const MOST_LINES = 200;
/** An answer of several lines has a dash behind the number of each but the last. */
interface Said {
  code: number;
  lines: string[];
}
const broke = (): XinuError => new XinuError('tool_failed', 'the connection to the mail service broke off');

/** One conversation with a server that takes mail in (RFC 5321). */
class Talk {
  #line: Socket | TLSSocket;
  #have = '';
  #wakes: (() => void) | null = null;
  #isOver = false;
  readonly #clock: SessionParts['clock'];

  constructor(line: Socket, clock: SessionParts['clock']) {
    [this.#line, this.#clock] = [line, clock];
    this.#listen();
  }
  #listen(): void {
    const line = this.#line;
    const over = (): void => {
      if (line !== this.#line) return;
      this.#isOver = true;
      this.#wakes?.();
    };
    line.on('data', (d: Buffer) => {
      if (line !== this.#line) return;
      this.#have += d.toString('latin1');
      this.#wakes?.();
    });
    for (const e of ['error', 'close', 'end']) line.on(e, over);
  }
  /** From here on in secret. What came before that and was not asked for could be of anybody, so it ends the talk. */
  async secure(host: string, ca: string | undefined): Promise<void> {
    if (this.#have !== '') throw broke();
    const plain = this.#line;
    plain.removeAllListeners('data');
    const tls = secure({ socket: plain, servername: host, ...(ca === undefined ? {} : { ca }) });
    this.#line = tls;
    this.#listen();
    await this.#within(
      new Promise<void>((resolve, reject) => {
        tls.once('secureConnect', resolve);
        for (const e of ['error', 'close']) tls.once(e, () => reject(broke()));
      }),
    );
  }
  async #within<T>(work: Promise<T>): Promise<T> {
    const { promise, reject } = Promise.withResolvers<never>();
    const timer = this.#clock.setTimer(STEP_MS, () => {
      reject(new XinuError('timeout', 'the mail service did not answer in time'));
      this.end();
    });
    try {
      return await Promise.race([work, promise]);
    } finally {
      timer.cancel();
    }
  }
  read(): Promise<Said> {
    return this.#within(this.#read());
  }
  async #read(): Promise<Said> {
    const lines: string[] = [];
    let first: string | null = null;
    for (;;) {
      const end = this.#have.indexOf('\n');
      if (end < 0) {
        if (this.#isOver || this.#have.length > MOST_LINE) throw broke();
        await new Promise<void>((resolve) => (this.#wakes = resolve));
        this.#wakes = null;
        continue;
      }
      const line = this.#have.slice(0, end).replace(/\r$/, '');
      this.#have = this.#have.slice(end + 1);
      const [, code, more, text = ''] = /^(\d{3})(?:([ -])(.*))?$/.exec(line) ?? [];
      // Every line of one answer has the same number. What does not is no answer at all.
      if (code === undefined || (first !== null && first !== code) || lines.length >= MOST_LINES)
        throw broke();
      first = code;
      lines.push(text);
      if (more !== '-') return { code: Number(code), lines };
    }
  }
  /** `line`: made here, with nothing of anybody else in it that could end it. */
  say(line: string): Promise<Said> {
    if (/[\r\n]/.test(line)) throw new Error('no line of a command');
    this.write(onTheLine(`${line}\r\n`));
    return this.read();
  }
  write(bytes: Buffer): void {
    if (this.#isOver) throw broke();
    this.#line.write(bytes);
  }
  end(): void {
    this.#line.destroy();
  }
}

const base64 = (s: string): string => Buffer.from(s).toString('base64');
const isFine = ({ code }: Said): boolean => code >= 200 && code < 300;
/** A dot alone in a line would end the mail, so one more stands before each that begins a line. */
const dotted = (raw: Buffer): Buffer =>
  Buffer.from(raw.toString('latin1').replaceAll(/^\./gm, '..'), 'latin1');

/** Hands a mail in at the server of an account that is read by IMAP, with the same app password. */
export class SmtpPoster implements Poster {
  readonly #p: SessionParts;
  constructor(p: SessionParts) {
    this.#p = p;
  }

  async post(c: Credentials, { letter, mayGo }: Submission, signal: AbortSignal): Promise<Taken> {
    const { entered, way, readers, raw } = await beforeIt(() => {
      const from = enteredIn(c);
      const to = wayOut(from.host);
      if (to === null) throw new EffectNotApplied('nobody knows where this service takes mail in');
      return {
        ...{ entered: from, way: to },
        readers: [...new Set([...letter.to, ...letter.cc, ...letter.bcc])].map(mustBeAddress),
        // Who gets it unseen is told to the server alone, and stands in no line of what the others get.
        raw: dotted(writtenOut(letter, { leavesOutBcc: true })),
      };
    });
    const both = c.signal === undefined ? signal : AbortSignal.any([signal, c.signal]);
    let talk: Talk | null = null;
    // Until the end of the text is said, the server has no whole mail and delivers none.
    let isSaid = false;
    const stop = (): void => talk?.end();
    both.addEventListener('abort', stop, { once: true });
    try {
      if (both.aborted) throw broke();
      const line = await this.#p.dialer().connect(way.host, way.port, {
        ...{ client: 'fetch', credentialId: 'mail', signal: both },
      });
      talk = new Talk(line, this.#p.clock);
      await this.#begin(talk, way, entered);
      await this.#envelope(talk, letter.from.address, readers);
      if ((await talk.say('DATA')).code !== 354)
        throw new EffectNotApplied('the mail service takes no mail now');
      mayGo();
      talk.write(raw);
      isSaid = true;
      talk.write(Buffer.from('.\r\n'));
      const said = await talk.read();
      if (isFine(said)) return {};
      // Only "never" is a refusal of what it holds by now. "Later", or a number that means nothing, leaves open what it does
      // with it.
      if (said.code >= 500 && said.code < 600)
        throw new EffectNotApplied(`the mail service refused it with ${said.code}`);
      throw new Error(`the mail service said ${said.code} to the whole mail`);
    } catch (e) {
      if (isSaid || e instanceof EffectNotApplied) throw e;
      throw Object.assign(new EffectNotApplied('the mail service could not take it'), { cause: e });
    } finally {
      both.removeEventListener('abort', stop);
      talk?.end();
    }
  }

  async #begin(talk: Talk, way: Way, entered: Entered): Promise<void> {
    if (!way.startsPlain) await talk.secure(way.host, this.#p.ca);
    if (!isFine(await talk.read())) throw new ConnectionError('server_unreachable');
    // It names no Mac and no program.
    const hello = 'EHLO [127.0.0.1]';
    let said = await talk.say(hello);
    if (way.startsPlain) {
      // Without it the password would go in the open, so nothing goes at all.
      if (!said.lines.some((l) => /^starttls$/i.test(l.trim())) || !isFine(await talk.say('STARTTLS')))
        throw new ConnectionError('server_unreachable');
      await talk.secure(way.host, this.#p.ca);
      said = await talk.say(hello);
    }
    if (!isFine(said)) throw new ConnectionError('server_unreachable');
    const names = namesFor(entered).toReversed();
    for (const [i, name] of names.entries()) {
      const is = await talk.say(`AUTH PLAIN ${base64(`\0${name}\0${entered.password}`)}`);
      if (isFine(is)) return;
      if (is.code < 500) throw new ConnectionError('server_unreachable');
      if (i === names.length - 1) throw new ConnectionError('expired');
    }
  }
  /** All of them or nobody: a mail that reaches half of its readers is another one than was approved. */
  async #envelope(talk: Talk, from: string, readers: readonly string[]): Promise<void> {
    if (!isFine(await talk.say(`MAIL FROM:<${mustBeAddress(from)}>`)))
      throw new EffectNotApplied('the mail service does not let this address send');
    for (const r of readers) {
      const said = await talk.say(`RCPT TO:<${r}>`);
      if (!isFine(said))
        throw new EffectNotApplied('the mail service refuses one of those who are to get it');
    }
  }
}
