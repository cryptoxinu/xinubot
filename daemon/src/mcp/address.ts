import { XinuError } from '../errors.ts';
import { isSecretName, looksLikeKey } from './env-policy.ts';

/** An address without its secrets. */
export interface ReadAddress {
  /** With `<name>` in the place of each part that is, or may be, a secret. */
  url: string;
  /** The names of those parts. */
  names: string[];
  /** Their values as they were written there, for those that were given with one. */
  values: Record<string, string>;
  /** One of them is a key by its name or by its form, and not only something that might be one. */
  hasKey: boolean;
}

const MAX_ADDRESS = 2048;
const MAX_VALUE = 1024;
/**
 * What stands in an address in the place of a secret. Whoever types it in means a secret there too. No rule of the
 * redactor takes a value that begins like this for a key, so a sheet with it can be kept and signed.
 */
const STAND_IN = /^<([\w.-]{1,64})>$/;
const STAND_INS = /<([\w.-]{1,64})>/g;

const wrong = (why: string): never => {
  throw new XinuError('invalid_argument', why);
};

/**
 * Many services give out a personal address, with a key as a part of its path or in its query. Such a part is kept like
 * any other key: it leaves the address and goes into the key store. So does whatever may be one: where nobody can tell,
 * a value that is hidden for nothing costs the owner nothing. `isSecret`: the redactor.
 */
export function addressOf(given: string, isSecret: (value: string) => boolean): ReadAddress {
  const url = URL.parse(given);
  if (url === null || given.length > MAX_ADDRESS) return wrong('this is no address');
  if (url.protocol !== 'https:') return wrong('the address of a server begins with https');
  if (url.username !== '' || url.password !== '') return wrong('an address holds no name and no password');
  if (isSecret(url.host))
    return wrong(
      'the name of this host holds a key, which cannot be kept apart. Ask the service for an address that has it elsewhere',
    );
  const names: string[] = [];
  const values: Record<string, string> = {};
  let hasKey = false;
  const hide = (wanted: string, value: string | null): string => {
    const name = /^[\w.-]{1,60}$/.test(wanted) ? wanted : 'key';
    let free = name;
    for (let n = 2; names.includes(free); n += 1) free = `${name}-${String(n)}`;
    names.push(free);
    if (value !== null) values[free] = value;
    return `<${free}>`;
  };
  const isKey = (text: string): boolean => isSecret(text) || looksLikeKey(text);
  /** One text of the address, in the form in which it is written there. `of`: the name that stands before it. */
  const part = (raw: string, of: string | null, mayBe: (text: string) => boolean): string => {
    const text = decoded(raw);
    const given = STAND_IN.exec(text)?.[1];
    if (given !== undefined) {
      hasKey = true;
      return hide(given, null);
    }
    const isNamed = of !== null && text !== '' && namesSecret(of);
    const isIt = isNamed || isKey(text);
    if (!isIt && !mayBe(text)) return raw;
    // Under a name of its own it may be something else, such as the number of a project.
    hasKey ||= of === null || isNamed || (isIt && !isIdName(of));
    return hide(of ?? 'key', raw);
  };
  /** `name=value`, or a name alone. Whoever puts a key there without a name puts it in the place of the name. */
  const pair = (raw: string): string => {
    const at = raw.indexOf('=');
    const name = at < 0 ? raw : raw.slice(0, at);
    const shown = part(name, null, (text) => !isPlain(text));
    if (at < 0) return shown;
    const known = shown === name ? decoded(name) : 'key';
    return `${shown}=${part(raw.slice(at + 1), known, (text) => !isPlain(text))}`;
  };
  const path = url.pathname
    .split('/')
    .map((piece) => {
      const [first = '', ...more] = piece.split(';');
      const shown = first.includes('=') ? pair(first) : part(first, null, isOddPart);
      return [shown, ...more.map(pair)].join(';');
    })
    .join('/');
  // Behind a semicolon stands another pair, or the rest of a value.
  const query = url.search
    .slice(1)
    .split(/(&|;(?=[^&;=]+=))/)
    .map((piece, i) => (i % 2 === 0 && piece !== '' ? pair(piece) : piece))
    .join('');
  return {
    url: `${url.origin}${path}${query === '' ? '' : `?${query}`}`,
    names: names.sort(),
    values,
    hasKey,
  };
}

const decoded = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/** The address as it is asked, with the values of the owner in it. Null when one of them cannot stand in an address. */
export function wholeAddress(
  { url, urlSecretKeys = [] }: { url: string; urlSecretKeys?: string[] },
  valueOf: (name: string) => string,
): string | null {
  // It is copied out of an address, so it may be written as one is.
  const values = new Map(urlSecretKeys.map((name) => [name, decoded(valueOf(name))]));
  // One of dots alone would lead to another place than the one that was signed.
  if ([...values.values()].some((v) => !isOneLine(v) || /^\.{1,2}$/.test(v))) return null;
  return url.replaceAll(STAND_INS, (all, name: string) => {
    const value = values.get(name);
    return value === undefined ? all : encodeURIComponent(value);
  });
}
const isOneLine = (v: string): boolean =>
  // eslint-disable-next-line no-control-regex
  v !== '' && v.length <= MAX_VALUE && v.isWellFormed() && !/[\0-\x1f\x7f]/.test(v);

/** A piece of a name: `apiKey`, `api_key` and `API-KEY` have the same ones. */
const piecesOf = (name: string): string[] =>
  name
    .replaceAll(/([a-z\d])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z\d]+/);
const SECRET_PIECES = new Set([
  ...['k', 'tok', 'pass', 'pwd', 'pw', 'pin', 'otp', 'auth', 'oauth', 'access', 'cred', 'creds', 'jwt'],
  ...['bearer', 'sig', 'sign', 'signature', 'hash', 'hmac', 'code', 'session', 'sess', 'sid', 'passphrase'],
]);
const namesSecret = (name: string): boolean =>
  isSecretName(name) || piecesOf(name).some((piece) => SECRET_PIECES.has(piece));
/** The value of such a name is long and odd without being a key: the number of a project, or of a team. */
const ID_PIECES = new Set([
  ...['id', 'ref', 'uuid', 'guid', 'project', 'workspace', 'team', 'org', 'organization', 'organisation'],
  ...['account', 'tenant', 'site', 'app', 'region', 'client', 'user', 'profile', 'database', 'db'],
]);
/** Its name says that it is a number of something, and nothing in it that it is a key. */
export const isIdOnly = (name: string): boolean => isIdName(name) && !namesSecret(name);
const isIdName = (name: string | null): boolean =>
  name !== null && piecesOf(name).some((piece) => ID_PIECES.has(piece));

/** Whether a part of the name of a host may be a key. It cannot leave the address, so the owner is told. */
export const mayBeKeyInHost = (host: string): boolean =>
  host.split('.').some((label) => looksLikeKey(label) || isRandom(label));

/** Letters that are no words: a long run of one case, or capitals in places where nobody puts them. */
const isRandom = (text: string): boolean =>
  text.split(/[^A-Za-z]+/).some((run) => run.length >= 16 && !isWords(run, 20));
function isWords(run: string, longest: number): boolean {
  const words = run.split(/(?<=[a-z])(?=[A-Z])/);
  return words.every((w) => w.length <= longest) && (run.length < 8 || run.length / words.length >= 3);
}
/** The same of a part of the path, in which longer words and numbers stand than in a query. */
const isOddPart = (text: string): boolean =>
  mixedIn(text).length > MOST_MIXED || text.split(/[^A-Za-z]+/).some((run) => !isWords(run, 20));
/** So many signs of pieces that mix letters and digits: a version or the name of a region, and no key. */
const MOST_MIXED = 7;
const mixedIn = (text: string): string =>
  text
    .split(/[^A-Za-z\d]+/)
    .filter((p) => /\d/.test(p) && /[A-Za-z]/.test(p))
    .join('');
/** Letters alone that somebody can guess or meet anywhere. */
export const isPlainWord = (value: string): boolean => /^[A-Za-z]+$/.test(value) && isWords(value, 15);
/** Words, numbers, dates and versions, as somebody types them. Everything else in a query may be a key. */
function isPlain(text: string): boolean {
  if (text.length > 64) return false;
  const pieces = text.split(/[^A-Za-z\d]+/);
  const digits = pieces.filter((p) => /^\d+$/.test(p));
  const letters = pieces.filter((p) => /^[A-Za-z]+$/.test(p));
  return (
    mixedIn(text).length <= MOST_MIXED &&
    digits.every((p) => p.length <= 7) &&
    digits.join('').length <= 14 &&
    letters.every((p) => isWords(p, 15))
  );
}
