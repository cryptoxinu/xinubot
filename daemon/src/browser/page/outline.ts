/**
 * One line of the outline that the library makes of a page: `- button "Search" [disabled] [ref=e12]`, or
 * `- text: words`. Below a link stands `- /url: address`.
 */
export interface Line {
  depth: number;
  role: string;
  name: string;
  /** `disabled`, `checked`, `level=2` and the like. */
  states: string[];
  /** The page gives it the hand of something to press, whatever its role says. */
  isPointer: boolean;
  ref: string | null;
  /** What stands after the colon: the text in it, or the value of a field. */
  text: string;
  url?: string;
  /** For a frame, and for what stands in it: the reference of the innermost frame around it. */
  frame: string | null;
}

/** As YAML writes a text. */
function plain(s: string): string {
  if (s.startsWith('"') && s.endsWith('"') && s.length > 1) {
    try {
      return String(JSON.parse(s));
    } catch {
      return s.slice(1, -1);
    }
  }
  return s.startsWith("'") && s.endsWith("'") && s.length > 1 ? s.slice(1, -1).replaceAll("''", "'") : s;
}

const HEAD = /^(\/?[\w-]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]*\])*)(?:: ?([\s\S]*))?$/;

export function parseOutline(text: string): Line[] {
  const lines: Line[] = [];
  const frames: { depth: number; ref: string }[] = [];
  for (const row of text.split('\n')) {
    const m = /^(\s*)- (.*)$/.exec(row);
    if (m === null) continue;
    const depth = (m[1] ?? '').length / 2;
    let body = m[2] ?? '';
    // The whole key stands in quotes when its name holds a sign that means something in YAML.
    const quoted = /^'((?:[^']|'')*)'(:?(?: [\s\S]*)?)$/.exec(body);
    if (quoted !== null) body = `${(quoted[1] ?? '').replaceAll("''", "'")}${quoted[2] ?? ''}`;
    const h = HEAD.exec(body);
    if (h === null) continue;
    const [, role = '', name, marks = '', rest = ''] = h;
    while ((frames.at(-1)?.depth ?? -1) >= depth) frames.pop();
    const last = lines.at(-1);
    if (role.startsWith('/')) {
      if (role === '/url' && last !== undefined) {
        const owner = lines.findLast((l) => l.depth < depth);
        if (owner !== undefined) owner.url = plain(rest);
      }
      continue;
    }
    const states = [...marks.matchAll(/\[([^\]]*)\]/g)].map((x) => x[1] ?? '');
    const ref = states.find((s) => s.startsWith('ref='))?.slice(4) ?? null;
    lines.push({
      ...{ depth, role, name: name === undefined ? '' : plain(name), ref },
      isPointer: states.includes('cursor=pointer'),
      states: states.filter((s) => !/^(?:ref=|cursor=|box=)/.test(s)),
      ...{ text: plain(rest), frame: frames.at(-1)?.ref ?? null },
    });
    if (role === 'iframe' && ref !== null) frames.push({ depth, ref });
  }
  return lines;
}

/** What a person can use, so a reference to it is worth its place. */
export const isControl = (l: Line): boolean => l.ref !== null && (CONTROLS.has(l.role) || l.isPointer);
const CONTROLS: ReadonlySet<string> = new Set([
  ...[
    'button',
    'link',
    'textbox',
    'searchbox',
    'combobox',
    'listbox',
    'option',
    'checkbox',
    'radio',
    'switch',
  ],
  ...['menuitem', 'menuitemcheckbox', 'menuitemradio', 'tab', 'slider', 'spinbutton', 'treeitem', 'gridcell'],
]);
export const FIELDS: ReadonlySet<string> = new Set([
  'textbox',
  'searchbox',
  'combobox',
  'spinbutton',
  'slider',
]);
/** They hold others and say nothing themselves. */
const WRAPPERS = new Set([
  'generic',
  'none',
  'presentation',
  'group',
  'rowgroup',
  'list',
  'paragraph',
  'document',
]);

/** Leaves out what only holds others, and moves up what stands in it. */
export function pruned(lines: readonly Line[]): Line[] {
  const out: Line[] = [];
  /** By how much the lines below each open wrapper move up. */
  const gone: { depth: number }[] = [];
  for (const [i, l] of lines.entries()) {
    while ((gone.at(-1)?.depth ?? -1) >= l.depth) gone.pop();
    // The label beside a field, whose name it is.
    const next = lines[i + 1];
    if (l.role === 'text' && next?.name === l.text && next.depth === l.depth) continue;
    const depth = l.depth - gone.length;
    const isEmpty = WRAPPERS.has(l.role) && l.name === '' && l.text === '';
    if (isEmpty) gone.push({ depth: l.depth });
    else if (l.role === 'img' && l.name === '') continue;
    else out.push({ ...l, depth, ...(WRAPPERS.has(l.role) && l.name === '' ? { role: 'text' } : {}) });
  }
  return out;
}

const MOST_NAME = 300;
const MOST_TEXT = 2000;
const MOST_URL = 400;
const cut = (s: string, n: number): string => (s.length <= n ? s : `${s.slice(0, n)}…`);

/** A line as the model reads it. What is no control has no reference, but for a frame, which can be scoped. */
export function shown(l: Line): string {
  const ref = l.ref !== null && (isControl(l) || l.role === 'iframe') ? ` [ref=${l.ref}]` : '';
  const states = l.states.map((s) => ` [${s}]`).join('');
  const name = l.name === '' ? '' : ` ${JSON.stringify(cut(l.name, MOST_NAME))}`;
  const text = l.text === '' ? '' : `: ${cut(l.text.replace(/\s+/g, ' '), MOST_TEXT)}`;
  // One that is longer is not worth its place, and the reference opens it as well.
  const url = l.url === undefined || l.url.length > MOST_URL ? '' : ` <${l.url}>`;
  return `${'  '.repeat(l.depth)}${l.role}${name}${states}${ref}${url}${text}`;
}

/** From a line on, whole lines, at most so many characters. */
export function pieceOfOutline(
  rows: readonly string[],
  offset: number,
  most: number,
): { text: string; nextOffset?: number } {
  let size = 0;
  let end = offset;
  for (; end < rows.length; end++) {
    size += (rows[end] ?? '').length + 1;
    if (size > most && end > offset) break;
  }
  const text = rows.slice(offset, end).join('\n');
  return end < rows.length ? { text, nextOffset: end } : { text };
}
