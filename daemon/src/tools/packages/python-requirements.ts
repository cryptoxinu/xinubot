import { type Specifier, comparePython, isPythonVersion, specifiersOf } from './python-versions.ts';

/** One line of what a package of Python needs, after PEP 508. */
export interface Requirement {
  name: string;
  extras: string[];
  specifiers: Specifier[];
  /** Whether it counts here, for one of these extras of the package that says it. */
  counts: (env: Readonly<Record<string, string>>, extras: readonly string[]) => boolean;
}

/** Points, lines and underscores are one sign, and small letters are large ones. */
export const pythonName = (name: string): string => name.toLowerCase().replaceAll(/[-_.]+/g, '-');

const LONGEST = 2000;
const LINE = /^([a-z\d](?:[\w.-]*[a-z\d])?)\s*(?:\[([^\]]*)\])?\s*(?:\(([^)]*)\)|([^;@]*))\s*(?:;(.*))?$/i;

/** Null for what is not understood, and for a package from an address of its own. */
export function requirementOf(text: string): Requirement | null {
  if (text.length > LONGEST) return null;
  const m = LINE.exec(text.trim());
  if (m === null) return null;
  const [, name = '', extras = '', inBrackets, plain = '', marker] = m;
  const specifiers = specifiersOf(inBrackets ?? plain);
  const said = marker === undefined ? null : markerOf(marker);
  if (specifiers === null || (marker !== undefined && said === null)) return null;
  return {
    ...{ name: pythonName(name), specifiers },
    extras: extras
      .split(',')
      .map((x) => pythonName(x.trim()))
      .filter((x) => x !== ''),
    counts: (env, of) => said === null || ['', ...of].some((extra) => said({ ...env, extra })),
  };
}

type Env = Readonly<Record<string, string>>;
type Marker = (env: Env) => boolean;
const TOKEN = /\s*(?:(\()|(\))|"([^"]*)"|'([^']*)'|(===|==|!=|<=|>=|~=|<|>)|([a-z][\w.]*))/iy;
type Token = { is: '(' | ')' | 'text' | 'op' | 'word'; value: string };

function tokensOf(text: string): Token[] | null {
  const all: Token[] = [];
  const rest = text.trimEnd();
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < rest.length) {
    const m = TOKEN.exec(rest);
    if (m === null) return null;
    const [, open, close, double, single, op, word] = m;
    if (open !== undefined) all.push({ is: '(', value: open });
    else if (close !== undefined) all.push({ is: ')', value: close });
    else if (op !== undefined) all.push({ is: 'op', value: op });
    else if (word !== undefined) all.push({ is: 'word', value: word });
    else all.push({ is: 'text', value: double ?? single ?? '' });
  }
  return all;
}

/** `python_version < "3.10" and (extra == "x" or os_name == "nt")`. */
function markerOf(text: string): Marker | null {
  const tokens = tokensOf(text);
  if (tokens === null) return null;
  let at = 0;
  const next = (is: Token['is'], value?: string): Token | null => {
    const t = tokens[at];
    if (t === undefined || t.is !== is || (value !== undefined && t.value !== value)) return null;
    at += 1;
    return t;
  };
  const either = (): Marker | null => joinedBy('or', both, (a, b) => (e) => a(e) || b(e));
  const both = (): Marker | null => joinedBy('and', one, (a, b) => (e) => a(e) && b(e));
  function joinedBy(
    word: string,
    part: () => Marker | null,
    join: (a: Marker, b: Marker) => Marker,
  ): Marker | null {
    let all = part();
    while (all !== null && next('word', word) !== null) {
      const more = part();
      all = more === null ? null : join(all, more);
    }
    return all;
  }
  const side = (): ((e: Env) => string) | null => {
    const fixed = next('text');
    if (fixed !== null) return () => fixed.value;
    const name = next('word');
    return name === null ? null : (e) => e[name.value] ?? '';
  };
  function one(): Marker | null {
    if (next('(') !== null) {
      const inner = either();
      return next(')') === null ? null : inner;
    }
    const left = side();
    const isNot = next('word', 'not') !== null;
    const isIn = next('word', 'in') !== null;
    if (isNot && !isIn) return null;
    const op = isIn ? (isNot ? 'not in' : 'in') : next('op')?.value;
    const right = side();
    if (left === null || right === null || op === undefined) return null;
    return (e) => compared(left(e), op, right(e));
  }
  const all = either();
  return at === tokens.length ? all : null;
}

function compared(left: string, op: string, right: string): boolean {
  if (op === 'in') return right.includes(left);
  if (op === 'not in') return !right.includes(left);
  if (isPythonVersion(left) && isPythonVersion(right.replace(/\.\*$/, ''))) {
    const [specifier] = specifiersOf(`${op}${right}`) ?? [];
    if (specifier !== undefined) return holds(left, specifier);
  }
  const d = left < right ? -1 : left > right ? 1 : 0;
  switch (op) {
    case '==':
    case '===':
      return d === 0;
    case '!=':
      return d !== 0;
    case '<':
      return d < 0;
    case '<=':
      return d <= 0;
    case '>':
      return d > 0;
    case '>=':
      return d >= 0;
    default:
      return false;
  }
}
/** Here a try-out of Python itself is met by nothing special: the plain order is what counts. */
function holds(left: string, { op, version }: Specifier): boolean {
  if (version.endsWith('.*') || op === '~=') {
    const [numbers, family] = [left.split('.'), version.replace(/\.\*$/, '').split('.')];
    const wanted = op === '~=' ? family.slice(0, -1) : family;
    const same = wanted.every((n, i) => Number(numbers[i] ?? 0) === Number(n));
    if (op === '~=') return same && comparePython(left, version) >= 0;
    return op === '!=' ? !same : same;
  }
  const d = comparePython(left, version);
  const is: Readonly<Record<string, boolean>> = {
    ...{ '==': d === 0, '===': left === version, '!=': d !== 0 },
    ...{ '<': d < 0, '<=': d <= 0, '>': d > 0, '>=': d >= 0 },
  };
  return is[op] ?? false;
}
