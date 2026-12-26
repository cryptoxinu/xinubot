import type { Json, JsonObject } from '@xinu/proto';
import { isIdOnly } from './address.ts';

const PUT = '[removed: key]';
/** A shorter value is taken out only where it stands as a word of its own. */
const LONG = 8;
const SHORTEST = 4;
/** The fields in which the protocol has files, as base64. */
const FILES = new Set(['data', 'blob']);

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
const decoded = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};
const escaped = (text: string): string => text.replaceAll(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

/** In base64 as it may stand in a text, with the signs of an address or without them. */
const codedOf = (value: string): string[] =>
  value.length < LONG
    ? []
    : (['base64', 'base64url'] as const).map((how) => Buffer.from(value).toString(how).replace(/=+$/, ''));
/** An address, or a short word without a digit. Any other name could be a key. */
const isName = (name: string): boolean =>
  /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(name) || (name.length < 16 && !/\d/.test(name));
/**
 * What of a `Basic` header may be the key. The password always; the name as well, since some services want the key there
 * with a fixed word after it, unless it is plainly the name of somebody, which a bot has to read.
 */
function keysIn(basic: string): string[] {
  const text = Buffer.from(basic, 'base64').toString();
  const at = text.indexOf(':');
  if (at < 0 || text.includes('\ufffd')) return [];
  const [name, password] = [text.slice(0, at), text.slice(at + 1)];
  const isAlone = password.length < SHORTEST && !name.includes('@');
  return [...(isAlone || !isName(name) ? [name] : []), password];
}

/**
 * What a server says back of its own key. The redactor knows a key by its form, and many have none; here each is known by
 * its value, so it is out before anything of an answer is stored, shown, or read by a bot.
 */
export class OwnKey {
  readonly #values = new Set<string>();
  #find: RegExp | null = null;

  /** By the names of the entries: `env.NAME`, `headers.Name` or `url.name`. */
  constructor(entries: Readonly<Record<string, string>>) {
    for (const [name, value] of Object.entries(entries)) {
      // The number of a project is in half of what its server tells, and without it a bot cannot work there.
      if (!(name.startsWith('url.') && isIdOnly(name.slice(4)))) this.add(value);
    }
  }
  /** One more, such as the token that goes with this request. */
  add(value: string): void {
    const bare = value.replace(/^(?:bearer|basic|token)\s+/i, '');
    const all = [bare, decoded(bare), encodeURIComponent(decoded(bare).toWellFormed()), ...codedOf(bare)];
    if (/^basic\s/i.test(value)) all.push(...keysIn(bare));
    // A short word of letters alone is a word of everybody.
    const news = all.filter(
      (v) => v.length >= (/^[a-z]*$/i.test(v) ? LONG : SHORTEST) && !this.#values.has(v),
    );
    if (news.length === 0) return;
    for (const v of news) this.#values.add(v);
    const longest = [...this.#values].sort((a, b) => b.length - a.length);
    const parts = longest.map((v) =>
      v.length >= LONG ? escaped(v) : `(?<![\\p{L}\\p{N}])${escaped(v)}(?![\\p{L}\\p{N}])`,
    );
    this.#find = new RegExp(parts.join('|'), 'giu');
  }

  isIn(text: string): boolean {
    if (this.#find === null) return false;
    this.#find.lastIndex = 0;
    return this.#find.test(text);
  }
  out(text: string): string {
    return this.#find === null ? text : text.replaceAll(this.#find, PUT);
  }

  /** `raw`: the text out of which `v` was read. Most answers hold nothing of it, and that shows without a walk. */
  outOf(raw: string, v: unknown): unknown {
    // Behind a backslash stands a sign in another form than in the key.
    if (this.#find === null || !(/\\|"(?:data|blob)"/.test(raw) || this.isIn(raw))) return v;
    return this.#walk(v as Json);
  }
  #walk(v: Json): Json {
    if (typeof v === 'string') return this.out(v);
    if (Array.isArray(v)) return v.map((x) => this.#walk(x));
    if (!isObject(v)) return v;
    return Object.fromEntries(
      Object.entries(v).map(([name, x]) => [
        this.out(name),
        // It goes back to the server as it is, and nobody else sees it.
        name === 'nextCursor'
          ? x
          : FILES.has(name) && typeof x === 'string'
            ? this.#file(this.out(x))
            : this.#walk(x),
      ]),
    );
  }
  /** The bytes of a file keep their places, for it says itself where each of its parts begins. */
  #file(base64: string): string {
    const bytes = Buffer.from(base64, 'base64');
    let isOther = false;
    for (const value of this.#values) {
      const key = Buffer.from(value);
      if (key.length < LONG) continue;
      for (let at = bytes.indexOf(key); at >= 0; at = bytes.indexOf(key, at + key.length)) {
        bytes.fill('x', at, at + key.length);
        isOther = true;
      }
    }
    return isOther ? bytes.toString('base64') : base64;
  }
}
