import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

/** What the sitting made, for GitHub gives none of it back: one text, in a place that asks before it tells. */
export interface Keep {
  has(): boolean;
  keep(text: string): void;
  /** On a Mac its owner is asked for a password each time. */
  read(): string;
  drop(): void;
}

export const KEPT_AS = 'Xinu Bot setup';
const SECURITY = '/usr/bin/security';
/** `security` takes a line of 4096 characters from its input, the command around the value included. */
const PART = 3000;
const COMMENT = 'Made by the setup of Xinu Bot. Keep it: GitHub gives none of it back.';
/** What `security` ends with when there is no such item. */
const NOT_FOUND = 44;
const IV = 12;
const TAG = 16;

/**
 * The login keychain. The text is sealed and cut into parts, which `security` may read, and the key to it is an item of
 * its own that no program may read before macOS has asked. So the owner is asked once, and not for each part. The key is
 * written last: where it is, the parts are whole.
 */
export class Keychain implements Keep {
  readonly #chain: string;
  readonly #asks: boolean;
  readonly #name: string;
  /** Only a test, with a keychain of its own, has nobody to ask. */
  constructor(chain: string, { asks, name = KEPT_AS }: { asks: boolean; name?: string }) {
    if (/["\\\n]/.test(chain)) throw new Error('This path of a keychain cannot be used');
    this.#chain = chain;
    this.#asks = asks;
    this.#name = name;
  }

  has(): boolean {
    return this.#find('key', []) !== undefined;
  }

  keep(text: string): void {
    if (this.has()) throw new Error(`"${this.#name}" is in the keychain already`);
    // Parts that a try left behind which did not come to its end.
    this.drop();
    const [key, iv] = [randomBytes(32), randomBytes(IV)];
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([cipher.update(gzipSync(text)), cipher.final()]);
    const sealed = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
    const parts = sealed.match(new RegExp(`.{1,${PART}}`, 'g')) ?? [];
    // One process, and every value goes in through its input: arguments can be read by other programs.
    const lines = parts.map((part, i) => this.#line(partName(i), part, ''));
    lines.push(this.#line('key', key.toString('hex'), this.#asks ? '-T "" ' : ''));
    let cause: unknown;
    try {
      execFileSync(SECURITY, ['-i'], { input: `${lines.join('\n')}\n`, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      // What lies there now decides, and not this word.
      cause = e;
    }
    if (this.#parts() !== sealed || !this.has()) {
      // Half of it would pass for the whole at the next start, which then makes nothing and cannot read this either.
      this.drop();
      throw new Error('The keychain did not take everything. Nothing is lost: start the same line again', {
        cause,
      });
    }
  }

  read(): string {
    const key = Buffer.from(this.#find('key', ['-w'])?.trim() ?? '', 'hex');
    const sealed = Buffer.from(this.#parts(), 'base64');
    if (key.length !== 32 || sealed.length < IV + TAG)
      throw new Error(`"${this.#name}" is not whole in the keychain`);
    const open = createDecipheriv('aes-256-gcm', key, sealed.subarray(0, IV));
    open.setAuthTag(sealed.subarray(IV, IV + TAG));
    return gunzipSync(Buffer.concat([open.update(sealed.subarray(IV + TAG)), open.final()])).toString('utf8');
  }

  drop(): void {
    // The key first: without it the parts say nothing.
    const names = ['key'];
    for (let i = 0; this.#find(partName(i), []) !== undefined; i++) names.push(partName(i));
    for (const name of names.filter((n) => this.#find(n, []) !== undefined))
      execFileSync(SECURITY, ['delete-generic-password', '-s', this.#name, '-a', name, this.#chain], {
        stdio: 'pipe',
      });
  }

  #line(account: string, value: string, access: string): string {
    const names = `-s "${this.#name}" -a "${account}" -j "${COMMENT}"`;
    return `add-generic-password ${names} ${access}-w ${value} "${this.#chain}"`;
  }

  #parts(): string {
    let all = '';
    for (let i = 0; ; i++) {
      const part = this.#find(partName(i), ['-w']);
      if (part === undefined) return all;
      all += part.trim();
    }
  }

  /** Undefined: there is none. With `-w` it is the value. */
  #find(account: string, how: readonly string[]): string | undefined {
    try {
      return execFileSync(
        SECURITY,
        ['find-generic-password', '-s', this.#name, '-a', account, ...how, this.#chain],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (e) {
      if ((e as { status?: unknown }).status === NOT_FOUND) return undefined;
      throw new Error(`macOS did not open "${this.#name}" in the keychain. Start again and choose "Allow"`, {
        cause: e,
      });
    }
  }
}

/**
 * A copy that a later one may replace. The later one is whole in a second place before the older one goes, so whatever
 * fails on the way, one of them can still be read. Where the second place holds something it is the latest.
 */
export class Replaceable implements Keep {
  readonly #place: Keep;
  readonly #second: Keep;
  constructor(place: Keep, second: Keep) {
    this.#place = place;
    this.#second = second;
  }

  has(): boolean {
    return this.#second.has() || this.#place.has();
  }

  keep(text: string): void {
    // A try before this one ended half way. Both places are to hold the same before the second one goes.
    if (this.#second.has()) this.#settle(this.#second.read());
    if (this.#place.has()) {
      this.#second.keep(text);
      this.#settle(text);
    } else this.#place.keep(text);
  }

  /** `text` is what the second place holds. */
  #settle(text: string): void {
    if (this.#place.has()) this.#place.drop();
    this.#place.keep(text);
    this.#second.drop();
  }

  read(): string {
    return (this.#second.has() ? this.#second : this.#place).read();
  }

  drop(): void {
    for (const one of [this.#place, this.#second]) if (one.has()) one.drop();
  }
}

const partName = (i: number): string => `part ${String(i + 1).padStart(2, '0')}`;
