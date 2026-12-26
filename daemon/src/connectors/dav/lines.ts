import { XinuError } from '../../errors.ts';

// The lines of iCalendar (RFC 5545) and vCard (RFC 2426, RFC 6350), which are written alike. What nobody here knows is
// kept as it came, so that a change of a title loses nothing that another program has written.

export interface Line {
  /** In capitals. The group in front of a line of a vCard, as `item1.`, is in `group`. */
  name: string;
  group?: string;
  /** Names in capitals. */
  params: [string, string[]][];
  /** As it stands there, with its marks. */
  value: string;
}
export interface Component {
  name: string;
  lines: Line[];
  parts: Component[];
}
/** Lines of one file. An address book in one file has more, and is none that is read here. */
const MOST_LINES = 200_000;
const DEEPEST = 8;
const unreadable = (): XinuError =>
  new XinuError('provider_error', 'this entry is not written as it should be');

/** Null: it is no line of either. */
function lineIn(text: string): Line | null {
  const head = /^(?:([A-Za-z0-9-]+)\.)?([A-Za-z0-9-]+)/.exec(text);
  if (head === null) return null;
  const params: [string, string[]][] = [];
  const param = /;([A-Za-z0-9-]+)(?:=((?:"[^"]*"|[^";:,]*)(?:,(?:"[^"]*"|[^";:,]*))*))?/y;
  let at = head[0].length;
  for (;;) {
    param.lastIndex = at;
    const found = param.exec(text);
    if (found === null) break;
    at = param.lastIndex;
    const values = (found[2] ?? '').match(/"[^"]*"|[^",]+/g) ?? [];
    // Without a name of its own it is a kind, as an old vCard writes it.
    const [name, all] =
      found[2] === undefined ? ['TYPE', [found[1] ?? '']] : [(found[1] ?? '').toUpperCase(), values];
    params.push([name, all.map((v) => v.replaceAll('"', ''))]);
  }
  if (text[at] !== ':') return null;
  return {
    ...{ name: (head[2] ?? '').toUpperCase(), params, value: text.slice(at + 1) },
    ...(head[1] === undefined ? {} : { group: head[1] }),
  };
}

/** The components of a file, one after the other. */
export function componentsIn(text: string): Component[] {
  // A long line goes on behind a blank.
  const lines = text
    .replace(/^\uFEFF/, '')
    .replaceAll(/\r\n?|\n/g, '\n')
    .replaceAll(/\n[ \t]/g, '')
    .split('\n');
  if (lines.length > MOST_LINES) throw unreadable();
  const top: Component = { name: '', lines: [], parts: [] };
  const path = [top];
  for (const one of lines) {
    if (one.trim() === '') continue;
    const line = lineIn(one);
    // One that is no line is left out by every program, and says nothing.
    if (line === null) continue;
    const value = line.value.trim().toUpperCase();
    const at = path.at(-1) ?? top;
    if (line.name === 'BEGIN') {
      if (path.length > DEEPEST) throw unreadable();
      const made: Component = { name: value, lines: [], parts: [] };
      at.parts.push(made);
      path.push(made);
    } else if (line.name === 'END') {
      if (at === top || at.name !== value) throw unreadable();
      path.pop();
    } else if (at !== top) at.lines.push(line);
  }
  if (path.length !== 1) throw unreadable();
  return top.parts;
}

/** A line is at most 75 bytes long, and no letter is cut in two. */
function folded(line: string): string {
  let [out, size] = ['', 0];
  for (const letter of line) {
    const long = Buffer.byteLength(letter);
    if (size + long > 74) [out, size] = [`${out}\r\n `, 1];
    out += letter;
    size += long;
  }
  return out;
}
/** What stands in a parameter: nothing there may end it. */
const quoted = (v: string): string => {
  const clean = v.replaceAll(/["\p{Cc}]/gu, '');
  return /[;:,]/.test(clean) ? `"${clean}"` : clean;
};
const textOfLine = ({ group, name, params, value }: Line): string =>
  folded(
    [
      `${group === undefined ? '' : `${group}.`}${name}`,
      ...params.map(([k, all]) => `;${k}=${all.map(quoted).join(',')}`),
      // Whatever was given: a line has no second one in it.
      `:${value.replaceAll(/[\r\n]+/g, ' ')}`,
    ].join(''),
  );
export function written(c: Component): string {
  const lines = (x: Component): string[] => [
    `BEGIN:${x.name}`,
    ...x.lines.map(textOfLine),
    ...x.parts.flatMap(lines),
    `END:${x.name}`,
  ];
  return `${lines(c).join('\r\n')}\r\n`;
}

/** What a server puts into an entry by itself, and what says nothing of the event. */
const OF_SERVER: ReadonlySet<string> = new Set([
  ...['PRODID', 'METHOD', 'CREATED', 'LAST-MODIFIED', 'DTSTAMP', 'CALSCALE'],
]);
/** Whether two files say the same, line for line, in whatever order: then nobody has put anything into it or taken it away. */
export function saysTheSame(a: Component, b: Component): boolean {
  const said = (c: Component): string =>
    JSON.stringify([
      ...[
        c.name,
        c.lines
          .filter((l) => !OF_SERVER.has(l.name))
          .map(plainOf)
          .sort(),
      ],
      // The zones that it names are written out by each program in its own way.
      c.parts
        .filter((p) => p.name !== 'VTIMEZONE')
        .map(said)
        .sort(),
    ]);
  return said(a) === said(b);
}
const plainOf = ({ group = '', name, params, value }: Line): string =>
  JSON.stringify([group, name, params.map(([k, all]) => [k, [...all].sort()]).sort(), value.trim()]);

/** Plain text out of a value, and back. */
export const textIn = (value: string): string =>
  value.replaceAll(/\\(.)/gs, (_, x: string) => (x === 'n' || x === 'N' ? '\n' : x));
export const textFor = (text: string): string =>
  text
    .replaceAll(/\r\n?/g, '\n')
    .replaceAll(/[^\P{Cc}\n\t]/gu, '')
    .replaceAll(/[\\;,]/g, (x) => `\\${x}`)
    .replaceAll('\n', '\\n');
/** Several texts in one value, divided by a mark that has no stroke before it. */
export function textsIn(value: string, mark: ';' | ','): string[] {
  const out = [''];
  for (const piece of value.match(/\\.|[^\\]|\\$/gs) ?? [])
    if (piece === mark) out.push('');
    else out.push(`${out.pop() ?? ''}${piece}`);
  return out.map(textIn);
}

export const lineOf = (c: Component, name: string): Line | undefined => c.lines.find((l) => l.name === name);
export const linesOf = (c: Component, name: string): Line[] => c.lines.filter((l) => l.name === name);
export const paramOf = (l: Line | undefined, name: string): string | undefined =>
  l?.params.find(([k]) => k === name)?.[1][0];
/** The component with these lines in the place of whatever it had of each name. */
export function withLines(c: Component, next: Readonly<Record<string, readonly Line[]>>): Component {
  const names = Object.keys(next);
  return {
    ...c,
    lines: [...c.lines.filter((l) => !names.includes(l.name)), ...names.flatMap((n) => [...(next[n] ?? [])])],
  };
}
export const plainLine = (name: string, value: string, params: Line['params'] = []): Line => ({
  ...{ name, params, value },
});
