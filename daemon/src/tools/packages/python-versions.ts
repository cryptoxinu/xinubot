/** The order of versions in Python and what a specifier lets through, after PEP 440. */

interface Parsed {
  epoch: number;
  release: number[];
  /** Below every other: a build for developers alone. Above every one: no try-out at all. */
  pre: [number, number];
  post: number;
  dev: number;
  ownPart: string[];
  isTry: boolean;
}

const VERSION =
  /^v?(?:(\d{1,9})!)?(\d{1,15}(?:\.\d{1,15})*)(?:[-_.]?(alpha|beta|preview|pre|a|b|c|rc)[-_.]?(\d{0,9}))?(?:-(\d{1,9})|[-_.]?(post|rev|r)[-_.]?(\d{0,9}))?(?:[-_.]?(dev)[-_.]?(\d{0,9}))?(?:\+([a-z\d]+(?:[-_.][a-z\d]+)*))?$/i;
const RANKS: Readonly<Record<string, number>> = { a: 0, alpha: 0, b: 1, beta: 1 };
const TRY = 2;
const NONE = 3;

function parsed(text: string): Parsed | null {
  const m = VERSION.exec(text.trim());
  if (m === null) return null;
  const [, epoch, release = '', pre, preN, postN, post, postM, dev, devN, local] = m;
  const release_ = release.split('.').map(Number);
  while (release_.length > 1 && release_.at(-1) === 0) release_.pop();
  const isPost = postN !== undefined || post !== undefined;
  const rank =
    pre === undefined ? (dev !== undefined && !isPost ? -1 : NONE) : (RANKS[pre.toLowerCase()] ?? TRY);
  return {
    ...{ epoch: Number(epoch ?? 0), release: release_, pre: [rank, Number(preN ?? 0)] },
    post: isPost ? Number(postN ?? postM ?? 0) : -1,
    dev: dev === undefined ? Infinity : Number(devN ?? 0),
    ownPart: local === undefined ? [] : local.toLowerCase().split(/[-_.]/),
    isTry: pre !== undefined || dev !== undefined,
  };
}

function compareLists(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
/** A number is above a word, and more parts are above fewer. */
function compareLocal(a: readonly string[], b: readonly string[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const [x, y] = [a[i], b[i]];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const [n, m] = [/^\d+$/.test(x), /^\d+$/.test(y)];
    if (n !== m) return n ? 1 : -1;
    const d = n ? Number(x) - Number(y) : x < y ? -1 : x > y ? 1 : 0;
    if (d !== 0) return d;
  }
  return 0;
}
const comparePublic = (a: Parsed, b: Parsed): number =>
  a.epoch - b.epoch ||
  compareLists(a.release, b.release) ||
  compareLists(a.pre, b.pre) ||
  a.post - b.post ||
  // Two without one are alike, and the difference of two infinities is no number.
  (a.dev === b.dev ? 0 : a.dev - b.dev);
const compareParsed = (a: Parsed, b: Parsed): number =>
  comparePublic(a, b) || compareLocal(a.ownPart, b.ownPart);

/** Like `sort` wants it. What is no version is below every one. */
export function comparePython(a: string, b: string): number {
  const [x, y] = [parsed(a), parsed(b)];
  if (x === null || y === null) return Number(x !== null) - Number(y !== null);
  return compareParsed(x, y);
}
export const isPythonVersion = (text: string): boolean => parsed(text) !== null;
/** An alpha, a beta, a candidate or a build of its developers. */
export const isTryOut = (text: string): boolean => parsed(text)?.isTry ?? false;

export interface Specifier {
  op: '==' | '!=' | '<=' | '>=' | '<' | '>' | '~=' | '===';
  version: string;
}

/** `>=2,<3`, or null when any part of it is not understood. */
export function specifiersOf(text: string): Specifier[] | null {
  const parts = text
    .split(',')
    .map((x) => x.trim())
    .filter((x) => x !== '');
  const all: Specifier[] = [];
  for (const part of parts) {
    const [, op, version = ''] = /^(===|==|!=|<=|>=|~=|<|>)\s*(\S+)$/.exec(part) ?? [];
    if (op === undefined) return null;
    const isPrefix = version.endsWith('.*') && (op === '==' || op === '!=');
    const known = parsed(isPrefix ? version.slice(0, -2) : version);
    if (op !== '===' && known === null) return null;
    if (op === '~=' && !/^v?(?:\d+!)?\d+\.\d/.test(version)) return null;
    all.push({ op: op as Specifier['op'], version });
  }
  return all;
}

/** The numbers of a release as they are written, zeros at the end included. */
const numbersOf = (text: string): number[] =>
  (/^v?(?:\d+!)?(\d+(?:\.\d+)*)/i.exec(text)?.[1] ?? '').split('.').map(Number);
function beginsWith(v: Parsed, version: string, prefix: string): boolean {
  const want = numbersOf(prefix);
  const have = numbersOf(version);
  return (parsed(prefix)?.epoch ?? 0) === v.epoch && want.every((n, i) => (have[i] ?? 0) === n);
}

function fits(version: string, { op, version: said }: Specifier): boolean {
  if (op === '===') return version.toLowerCase() === said.toLowerCase();
  const v = parsed(version);
  const isPrefix = said.endsWith('.*');
  const s = parsed(isPrefix ? said.slice(0, -2) : said);
  if (v === null || s === null) return false;
  const same = isPrefix
    ? beginsWith(v, version, said.slice(0, -2))
    : (s.ownPart.length === 0 ? comparePublic(v, s) : compareParsed(v, s)) === 0;
  const isSameRelease = v.epoch === s.epoch && compareLists(v.release, s.release) === 0;
  switch (op) {
    case '==':
      return same;
    case '!=':
      return !same;
    case '<=':
      return comparePublic(v, s) <= 0;
    case '>=':
      return comparePublic(v, s) >= 0;
    // A try-out of the version itself is not below it, and a repair of it is not above it.
    case '<':
      return comparePublic(v, s) < 0 && (s.isTry || !v.isTry || !isSameRelease);
    case '>':
      return comparePublic(v, s) > 0 && (s.post >= 0 || v.post < 0 || !isSameRelease);
    case '~=': {
      const family = numbersOf(said).slice(0, -1).join('.');
      return (
        comparePublic(v, s) >= 0 && beginsWith(v, version, s.epoch === 0 ? family : `${s.epoch}!${family}`)
      );
    }
  }
}
export const fitsAll = (version: string, all: readonly Specifier[]): boolean =>
  all.every((s) => fits(version, s));
/** Whether somebody asked for a try-out by its number. */
export const asksForTry = (all: readonly Specifier[]): boolean =>
  all.some((s) => s.op !== '!=' && s.op !== '<' && isTryOut(s.version));
