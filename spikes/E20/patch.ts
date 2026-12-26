// Candidate 2: the smallest literal patch. It sets literal values in cells, takes away the stored value of every formula
// that depends on them, and asks the app for a full calculation. It works out no formula. What it cannot bound, it refuses.
import { readFileSync, writeFileSync } from 'node:fs';
import type { Edit, Value } from '../../daemon/test/fixtures/workbooks/edits.ts';
import { Refused, readZip, replaceParts, unpack } from './zip.ts';

/** `was` and `now` are byte offsets in the part before and after. Everything outside them is equal. */
export interface ChangedSpan {
  part: string;
  was: [number, number];
  now: [number, number];
  kind: 'cell' | 'cached_value' | 'calc_flag';
}
interface Rect {
  sheet: number;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}
/** A reference in a formula: which of its four ends move with the cell, or the row of the cell itself. */
interface Ref extends Rect {
  moves: [boolean, boolean, boolean, boolean];
  ownRow?: boolean;
}
interface Formula {
  sheet: number;
  row: number;
  col: number;
  refs: Ref[];
  dr: number;
  dc: number;
  out: Rect;
}
interface Span {
  from: number;
  to: number;
  text: string;
  kind: ChangedSpan['kind'];
}
interface Table {
  sheet: number;
  r1: number;
  c1: number;
  r2: number;
  c2: number;
  header: number;
  totals: number;
  columns: string[];
}
interface Sheet {
  name: string;
  part: string;
  text: string;
  prefix: string;
  cells: Map<string, { from: number; head: number; to: number; attributes: string }>;
  formulas: Formula[];
  arrays: Rect[];
  used: Rect;
  rows: Map<number, { attributes: string; at: { col: number; from: number }[]; end: number }>;
}

const MAIN = ['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main'];
const MAX_ROW = 1_048_576;
const MAX_COL = 16_384;
const WORK = 300_000_000;
const no = (why: string): never => {
  throw new Refused(why);
};
const needsApp = (why: string): never => no(`needs_app: ${why}`);

const colOf = (letters: string) => [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
const key = (sheet: number, row: number, col: number) => (sheet * MAX_ROW + row) * MAX_COL + col - 1;
const inside = (r: Rect, sheet: number, row: number, col: number) =>
  r.sheet === sheet && row >= r.r1 && row <= r.r2 && col >= r.c1 && col <= r.c2;
const attribute = (tag: string, name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)?.slice(1).find((x) => x !== undefined);
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const plain = (xml: string) =>
  xml.replace(/&(?:#x([0-9a-fA-F]+)|#(\d+)|(\w+));/g, (all, hex?: string, dec?: string, name?: string) =>
    hex !== undefined ? String.fromCodePoint(parseInt(hex, 16)) : dec !== undefined ? String.fromCodePoint(Number(dec)) : (ENTITIES[name!] ?? all),
  );
/** Text is scanned one character a byte, so that an offset in it is an offset in the file. */
const utf8 = (bytes: string) => Buffer.from(bytes, 'latin1').toString('utf8');
const bytesOf = (text: string) => Buffer.from(text, 'utf8').toString('latin1');

function rect(sheet: number, a1: string): Rect {
  const m = /^\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/i.exec(a1) ?? no(`invalid_file: ${a1}`);
  const [r1, c1] = [Number(m[2]), colOf(m[1]!)];
  return { sheet, r1, c1, r2: Number(m[4] ?? r1), c2: m[3] === undefined ? c1 : colOf(m[3]) };
}

/** The prefix of the main names in a part, `x:` or none. A part in another shape is not read. */
function prefixOf(text: string, root: string): string {
  if (/<!/.test(text)) no('unsupported: markup that a workbook does not need');
  const m = new RegExp(`<((?:[\\w.-]+:)?)${root}(?=[\\s>])([^>]*)>`).exec(text) ?? no(`invalid_file: ${root}`);
  const space = attribute(m[2]!, m[1] === '' ? 'xmlns' : `xmlns:${m[1]!.slice(0, -1)}`);
  if (!MAIN.includes(space ?? '')) no(`unsupported: ${root}`);
  return m[1]!;
}

// ------------------------------------------------------------------------------------------------ formulas

type Token = { is: 'ref'; refs: Ref[] } | { is: 'open'; name: string } | { is: 'mark'; text: string };
interface Context {
  sheets: string[];
  names: Map<string, string>;
  tables: Map<string, Table>;
}
const NAME = '[\\p{L}_\\\\][\\p{L}\\p{N}_.\\\\?]*';
const CELL = '\\$?[A-Za-z]{1,3}\\$?[0-9]{1,7}';
const NEXT = new RegExp(
  [
    '(?<text>"(?:[^"]|"")*")',
    '(?<error>#(?:REF!|N/A|NAME\\?|VALUE!|DIV/0!|NUM!|NULL!|SPILL!|CALC!|GETTING_DATA|FIELD!|BLOCKED!))',
    `(?<sheet>(?:'(?:[^']|'')+'|(?:\\[\\d+\\])?[\\p{L}\\p{N}_.]*(?::[\\p{L}\\p{N}_.]+)?)!)`,
    `(?<cells>${CELL}(?::${CELL})?|\\$?[A-Za-z]{1,3}:\\$?[A-Za-z]{1,3}|\\$?[0-9]{1,7}:\\$?[0-9]{1,7})(?![\\p{L}\\p{N}_.(\\[!])`,
    '(?<number>(?:[0-9]+\\.?[0-9]*|\\.[0-9]+)(?:[eE][+-]?[0-9]+)?)',
    `(?<call>${NAME})\\(`,
    `(?<name>${NAME})(?<columns>\\[(?:[^\\[\\]']|'.|\\[(?:[^\\[\\]']|'.)*\\])*\\])?`,
    '(?<mark>[-+*/^&=<>(),;%{}@\\s])',
  ].join('|'),
  'uy',
);
const CONSTANT = /^(?:TRUE|FALSE)$/i;

const whole = (sheet: number, r1: number, c1: number, r2: number, c2: number): Ref => ({ sheet, r1, c1, r2, c2, moves: [false, false, false, false] });

function reference(sheet: number, text: string): Ref {
  const [a, b = a] = text.split(':') as [string, string?];
  const end = (x: string) => /^(\$?)([A-Za-z]*)(\$?)([0-9]*)$/.exec(x)!;
  const [p, q] = [end(a), end(b)];
  const columnFixed = (m: RegExpExecArray) => m[1] === '$' || m[2] === '';
  // In `$5` the first mark belongs to the row, since there is no column.
  const rowFixed = (m: RegExpExecArray) => m[4] === '' || (m[2] === '' ? m[1] === '$' : m[3] === '$');
  const row = (m: RegExpExecArray, otherwise: number) => (m[4] === '' ? otherwise : Number(m[4]));
  const col = (m: RegExpExecArray, otherwise: number) => (m[2] === '' ? otherwise : colOf(m[2]!));
  const r = { r1: row(p, 1), c1: col(p, 1), r2: row(q, MAX_ROW), c2: col(q, MAX_COL) };
  return { sheet, ...r, moves: [!rowFixed(p), !columnFixed(p), !rowFixed(q), !columnFixed(q)] };
}

function tableColumns(t: Table, text: string | undefined): Ref {
  const body = whole(t.sheet, t.r1 + t.header, t.c1, t.r2 - t.totals, t.c2);
  if (text === undefined || text === '[]') return body;
  const items = [...text.slice(1, -1).matchAll(/\[((?:[^[\]']|'.)*)\]/g)].map((m) => m[1]!);
  const parts = items.length > 0 ? items : [text.slice(1, -1)];
  const columns: number[] = [];
  let out = body;
  for (const part of parts) {
    if (part === '#This Row') out = { ...out, ownRow: true };
    else if (part.startsWith('#')) out = { ...out, r1: t.r1, r2: t.r2 }; // more than it names: never less
    else {
      const at = t.columns.indexOf(part.replace(/'(.)/g, '$1').toLowerCase());
      if (at < 0) needsApp(`dependant not bounded: column ${part}`);
      columns.push(t.c1 + at);
    }
  }
  return columns.length === 0 ? out : { ...out, c1: Math.min(...columns), c2: Math.max(...columns) };
}

/** Every range that a formula reads. A formula that can read more than it names is refused. */
function references(formula: string, sheet: number, ctx: Context, seen: readonly string[] = []): Ref[] {
  const tokens: Token[] = [];
  let on: number[] | 'outside' | undefined;
  NEXT.lastIndex = 0;
  for (let at = 0; at < formula.length; at = NEXT.lastIndex) {
    NEXT.lastIndex = at;
    const g = NEXT.exec(formula)?.groups ?? needsApp(`dependant not bounded: formula at "${formula.slice(at, at + 12)}"`);
    const resume = NEXT.lastIndex;
    const sheets: number[] | 'outside' = on ?? [sheet];
    if (g['sheet'] !== undefined) {
      const raw = g['sheet'].slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'");
      if (raw.startsWith('[0]')) needsApp('dependant not bounded: a name');
      if (raw.includes('[')) on = 'outside';
      else {
        const [a, b = a] = raw.split(':').map((s) => ctx.sheets.indexOf(s.toLowerCase())) as [number, number?];
        if (a < 0 || b < 0) needsApp(`dependant not bounded: sheet ${raw}`);
        on = Array.from({ length: Math.abs(b - a) + 1 }, (_, i) => Math.min(a, b) + i);
      }
      continue;
    }
    on = undefined;
    if (g['cells'] !== undefined) {
      tokens.push({ is: 'ref', refs: sheets === 'outside' ? [] : sheets.map((s) => reference(s, g['cells']!)) });
    } else if (g['call'] !== undefined) {
      const name = g['call'].toUpperCase().replace(/^(?:_XLFN\.|_XLWS\.)+/, '');
      if (name === 'INDIRECT' || name === 'OFFSET') needsApp(`dependant not bounded: ${name}`);
      tokens.push({ is: 'open', name });
    } else if (g['name'] !== undefined) {
      const name = g['name'].toLowerCase();
      if (sheets === 'outside') tokens.push({ is: 'ref', refs: [] });
      else if (g['columns'] === undefined && (CONSTANT.test(name) || name.startsWith('_xlpm.'))) tokens.push({ is: 'mark', text: name });
      else if (ctx.tables.has(name)) tokens.push({ is: 'ref', refs: [tableColumns(ctx.tables.get(name)!, g['columns'])] });
      else {
        const id = [`${sheets[0]}!${name}`, name].find((x) => ctx.names.has(x)) ?? needsApp(`dependant not bounded: name ${g['name']}`);
        if (seen.includes(id)) needsApp('dependant not bounded: a name that names itself');
        const refs = references(ctx.names.get(id)!, sheets[0]!, ctx, [...seen, id]);
        if (refs.some((r) => r.moves.includes(true))) needsApp(`dependant not bounded: name ${g['name']} moves`);
        tokens.push({ is: 'ref', refs });
      }
      NEXT.lastIndex = resume; // the names inside a name use the same expression
    } else if (g['mark'] !== undefined && g['mark'].trim() !== '') tokens.push({ is: 'mark', text: g['mark'] });
    else if (g['error'] === undefined && g['mark'] === undefined) tokens.push({ is: 'mark', text: 'value' });
  }
  for (const [i, t] of tokens.entries()) if (t.is === 'open' && /^(?:SUM|AVERAGE)IF$/.test(t.name)) stretch(tokens, i);
  return tokens.flatMap((t) => (t.is === 'ref' ? t.refs : []));
}

/** `SUMIF(A1:A9, x, B1)` reads B1:B9: the third range takes the shape of the first. */
function stretch(tokens: Token[], at: number): void {
  const args: Token[][] = [[]];
  let depth = 0;
  for (const t of tokens.slice(at + 1)) {
    if (t.is === 'open' || (t.is === 'mark' && (t.text === '(' || t.text === '{'))) depth++;
    if (t.is === 'mark' && (t.text === ')' || t.text === '}') && depth-- === 0) break;
    if (t.is === 'mark' && t.text === ',' && depth === 0) args.push([]);
    else args.at(-1)!.push(t);
  }
  const [first, , third] = args;
  if (third === undefined || third.length === 0) return;
  const single = (a: Token[]) => (a.length === 1 && a[0]!.is === 'ref' && a[0].refs.length === 1 ? a[0].refs[0]! : undefined);
  const [test, sum] = [single(first!), single(third)];
  if (test === undefined || sum === undefined) return needsApp('dependant not bounded: SUMIF');
  sum.r2 = Math.max(sum.r2, Math.min(MAX_ROW, sum.r1 + test.r2 - test.r1));
  sum.c2 = Math.max(sum.c2, Math.min(MAX_COL, sum.c1 + test.c2 - test.c1));
}

// ------------------------------------------------------------------------------------------------ a sheet

function scan(index: number, name: string, part: string, text: string, ctx: Context, wanted: ReadonlySet<string>): Sheet {
  const p = prefixOf(text, 'worksheet');
  const sheet: Sheet = { name, part, text, prefix: p, cells: new Map(), formulas: [], arrays: [], used: { sheet: index, r1: Infinity, c1: Infinity, r2: 0, c2: 0 }, rows: new Map() };
  const start = text.indexOf(`<${p}sheetData`);
  if (start < 0) return sheet;
  const wantedRows = new Set([...wanted].map((w) => Number(/\d+$/.exec(w)![0])));
  const masters = new Map<string, { refs: Ref[]; row: number; col: number }>();
  const tag = new RegExp(`<${p}(row|c)(?=[\\s/>])([^>]*)>|</${p}(row|sheetData)>`, 'g');
  const formulaTag = new RegExp(`<${p}f(?=[\\s/>])([^>]*)>`, 'g');
  const close = `</${p}c>`;
  tag.lastIndex = start;
  let [row, col, nextFormula] = [0, 0, 0];
  for (let m = tag.exec(text); m !== null && m[3] !== 'sheetData'; m = tag.exec(text)) {
    if (m[3] === 'row') {
      const open = sheet.rows.get(row);
      if (open !== undefined) open.end = m.index;
      continue;
    }
    const attributes = m[2]!;
    if (m[1] === 'row') {
      row = Number(attribute(attributes, 'r') ?? row + 1);
      col = 0;
      if (wantedRows.has(row) && !attributes.endsWith('/')) sheet.rows.set(row, { attributes, at: [], end: 0 });
      continue;
    }
    const given = /(?:^|\s)r="([A-Z]+)(\d+)"/.exec(attributes);
    if (given !== null && Number(given[2]) !== row) no('invalid_file: a cell in the wrong row');
    col = given === null ? col + 1 : colOf(given[1]!);
    const head = tag.lastIndex;
    const to = attributes.endsWith('/') ? head : text.indexOf(close, head) + close.length;
    tag.lastIndex = to;
    const u = sheet.used;
    if (row < u.r1) u.r1 = row;
    if (row > u.r2) u.r2 = row;
    if (col < u.c1) u.c1 = col;
    if (col > u.c2) u.c2 = col;
    if (wantedRows.has(row)) {
      sheet.rows.get(row)?.at.push({ col, from: m.index });
      sheet.cells.set(`${row},${col}`, { from: m.index, head, to, attributes });
    }
    if (nextFormula < head) {
      nextFormula = text.indexOf(`<${p}f`, head);
      if (nextFormula < 0) nextFormula = Infinity;
    }
    if (nextFormula >= to) continue;
    formulaTag.lastIndex = head;
    const f = formulaTag.exec(text);
    if (f === null || f.index >= to) continue;
    const kind = attribute(f[1]!, 't');
    const own: Rect = { sheet: index, r1: row, c1: col, r2: row, c2: col };
    if (kind === 'dataTable') needsApp('dependant not bounded: a data table');
    const written = f[1]!.endsWith('/') ? '' : plain(utf8(text.slice(formulaTag.lastIndex, text.indexOf(`</${p}f>`, formulaTag.lastIndex))));
    const formula: Formula = { sheet: index, row, col, refs: [], dr: 0, dc: 0, out: own };
    const group = attribute(f[1]!, 'si');
    if (kind === 'shared' && written === '') {
      const master = masters.get(group!) ?? no('invalid_file: a shared formula without its first cell');
      Object.assign(formula, { refs: master.refs, dr: row - master.row, dc: col - master.col });
    } else {
      formula.refs = references(written, index, ctx);
      if (kind === 'shared') masters.set(group!, { refs: formula.refs, row, col });
    }
    if (kind === 'array') {
      formula.out = rect(index, attribute(f[1]!, 'ref') ?? no('invalid_file: array'));
      sheet.arrays.push(formula.out);
    }
    sheet.formulas.push(formula);
  }
  return sheet;
}

/** The place of a reference for one cell. A reference that leaves the sheet wraps round in the app; here it is refused. */
function placed(f: Formula, r: Ref): Rect {
  if (r.ownRow === true) return { ...r, r1: f.row, r2: f.row };
  const [a, b, c, d] = r.moves;
  const out = { sheet: r.sheet, r1: r.r1 + (a ? f.dr : 0), c1: r.c1 + (b ? f.dc : 0), r2: r.r2 + (c ? f.dr : 0), c2: r.c2 + (d ? f.dc : 0) };
  const ordered = { sheet: r.sheet, r1: Math.min(out.r1, out.r2), c1: Math.min(out.c1, out.c2), r2: Math.max(out.r1, out.r2), c2: Math.max(out.c1, out.c2) };
  if (ordered.r1 < 1 || ordered.c1 < 1 || ordered.r2 > MAX_ROW || ordered.c2 > MAX_COL) needsApp('dependant not bounded: a reference over the edge');
  return ordered;
}

/** Every formula that depends on a named cell, directly or through others. */
function dependants(formulas: readonly Formula[], named: readonly Rect[]): Set<Formula> {
  const near = new Map<number, Formula[]>();
  const far = new Map<number, { rect: Rect; formula: Formula }[]>();
  let work = 0;
  for (const formula of formulas) {
    for (const ref of formula.refs) {
      const r = placed(formula, ref);
      if ((r.r2 - r.r1 + 1) * (r.c2 - r.c1 + 1) > 32) {
        const list = far.get(r.sheet);
        if (list === undefined) far.set(r.sheet, [{ rect: r, formula }]);
        else list.push({ rect: r, formula });
        continue;
      }
      for (let row = r.r1; row <= r.r2; row++) {
        for (let col = r.c1; col <= r.c2; col++) {
          const k = key(r.sheet, row, col);
          const list = near.get(k);
          if (list === undefined) near.set(k, [formula]);
          else list.push(formula);
        }
      }
    }
  }
  const found = new Set<Formula>();
  const queue = [...named];
  const add = (f: Formula) => {
    if (found.has(f)) return;
    found.add(f);
    queue.push(f.out);
  };
  for (let q = queue.shift(); q !== undefined; q = queue.shift()) {
    const list = far.get(q.sheet) ?? [];
    let kept = 0;
    for (const x of list) {
      if (found.has(x.formula)) continue;
      if (x.rect.r1 <= q.r2 && x.rect.r2 >= q.r1 && x.rect.c1 <= q.c2 && x.rect.c2 >= q.c1) add(x.formula);
      else list[kept++] = x;
    }
    work += list.length + (q.r2 - q.r1 + 1) * (q.c2 - q.c1 + 1);
    if (work > WORK) no('too_large: dependants');
    list.length = kept;
    for (let row = q.r1; row <= q.r2; row++) {
      for (let col = q.c1; col <= q.c2; col++) near.get(key(q.sheet, row, col))?.forEach(add);
    }
  }
  return found;
}

// ------------------------------------------------------------------------------------------------ writing

function content(value: Value, p: string): { type: string; body: string } {
  if (value === null) return { type: '', body: '' };
  if (typeof value === 'boolean') return { type: ' t="b"', body: `<${p}v>${value ? 1 : 0}</${p}v>` };
  if (typeof value === 'object') {
    if (!/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value.n) || !Number.isFinite(Number(value.n))) no('invalid_value: number');
    if (value.n.replace(/[eE].*$/, '').replace(/[-.]/g, '').replace(/^0+/, '').length > 15) no('invalid_value: more than 15 digits');
    return { type: '', body: `<${p}v>${value.n}</${p}v>` };
  }
  if (value.startsWith('=')) needsApp('a formula as the new value');
  // eslint-disable-next-line no-control-regex
  if (value.length > 32_767 || /[\0-\x08\x0b-\x1f\ufffe\uffff]|_x[0-9a-f]{4}_/i.test(value) || !value.isWellFormed()) no('invalid_value: text');
  const text = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return { type: ' t="inlineStr"', body: `<${p}is><${p}t xml:space="preserve">${text}</${p}t></${p}is>` };
}

const withoutType = (attributes: string) => attributes.replace(/\/$/, '').replace(/\s+t\s*=\s*(?:"[^"]*"|'[^']*')/, '').trimEnd();

export function apply(bytes: Buffer, changes: readonly Edit[]): { bytes: Buffer; manifest: ChangedSpan[]; derived: string[] } {
  const zip = readZip(bytes);
  const part = new Map(zip.entries.map((e) => [e.name, e]));
  const read = (name: string) => unpack(zip, part.get(name) ?? no(`invalid_file: ${name} is missing`)).toString('latin1');
  if (zip.entries.some((e) => /^_xmlsignatures\//i.test(e.name))) needsApp('the package is signed');

  const links = (name: string) => {
    const file = name.replace(/([^/]*)$/, '_rels/$1.rels');
    if (!part.has(file)) return [];
    return [...read(file).matchAll(/<(?:\w+:)?Relationship\s([^>]*)>/g)].map(([, a]) => {
      const target = plain(utf8(attribute(a!, 'Target') ?? ''));
      return { id: attribute(a!, 'Id'), type: attribute(a!, 'Type')?.replace(/^.*\//, ''), part: decodeURI(new URL(target, `file:///${name}`).pathname).slice(1) };
    });
  };
  const root = links('').find((l) => l.type === 'officeDocument')?.part ?? no('invalid_file: no workbook');
  const workbook = read(root);
  const p = prefixOf(workbook, 'workbook');
  const bookLinks = links(root);
  const listed = [...workbook.matchAll(new RegExp(`<${p}sheet\\s([^>]*)>`, 'g'))].map(([, a]) => ({
    name: plain(utf8(attribute(a!, 'name') ?? '')),
    link: bookLinks.find((l) => l.id === attribute(a!, '[\\w]+:id')),
  }));
  const ctx: Context = { sheets: listed.map((s) => s.name.toLowerCase()), names: new Map(), tables: new Map() };
  for (const [, a, text] of workbook.matchAll(new RegExp(`<${p}definedName\\s([^>]*)>([^<]*)</`, 'g'))) {
    const scope = attribute(a!, 'localSheetId');
    ctx.names.set(`${scope === undefined ? '' : `${scope}!`}${plain(utf8(attribute(a!, 'name')!)).toLowerCase()}`, plain(utf8(text!)));
  }
  const blocked: { rect: Rect; why: string }[] = [];
  for (const [index, s] of listed.entries()) {
    for (const link of s.link === undefined ? [] : links(s.link.part)) {
      if (link.type === 'table') {
        const text = read(link.part);
        const head = new RegExp(`<${prefixOf(text, 'table')}table\\s([^>]*)>`).exec(text)![1]!;
        const at = rect(index, attribute(head, 'ref')!);
        const table = { ...at, header: Number(attribute(head, 'headerRowCount') ?? 1), totals: Number(attribute(head, 'totalsRowCount') ?? 0) };
        const columns = [...text.matchAll(/<(?:\w+:)?tableColumn\s([^>]*)>/g)].map(([, a]) => plain(utf8(attribute(a!, 'name')!)).toLowerCase());
        ctx.tables.set(plain(utf8(attribute(head, 'displayName')!)).toLowerCase(), { ...table, columns });
        if (table.header > 0) blocked.push({ rect: { ...at, r2: at.r1 + table.header - 1 }, why: 'the header of a table' });
        if (table.totals > 0) blocked.push({ rect: { ...at, r1: at.r2 - table.totals + 1 }, why: 'the totals of a table' });
        blocked.push({ rect: { ...at, r1: at.r2 + 1, r2: at.r2 + 1 }, why: 'the row under a table' });
      } else if (link.type === 'pivotTable') {
        const a = /<(?:\w+:)?location\s([^>]*)>/.exec(read(link.part))?.[1] ?? '';
        const at = rect(index, attribute(a, 'ref')!);
        const filters = Number(attribute(a, 'rowPageCount') ?? 0);
        blocked.push({ rect: { ...at, r1: Math.max(1, at.r1 - (filters > 0 ? filters + 1 : 0)) }, why: 'the output of a pivot table' });
      }
    }
  }
  const targets = changes.map((c) => ({ ...c, at: rect(listed.findIndex((s) => s.name === c.sheet), c.ref) }));
  if (targets.some((t) => t.at.sheet < 0)) no('not_found: sheet');
  targets.sort((a, b) => a.at.r1 - b.at.r1 || a.at.c1 - b.at.c1); // two new cells at one place go in order

  const sheets = listed.map((s, i) => {
    if (s.link?.type !== 'worksheet') return undefined;
    const wanted = new Set(targets.filter((t) => t.at.sheet === i).map((t) => t.ref));
    return scan(i, s.name, s.link.part, read(s.link.part), ctx, wanted);
  });

  const spans = new Map<string, Span[]>();
  const put = (name: string, span: Span) => void (spans.get(name)?.push(span) ?? spans.set(name, [span]));
  for (const t of targets) {
    const { sheet: index, r1: row, c1: col } = t.at;
    const sheet = sheets[index] ?? needsApp('not a sheet of cells');
    const x = sheet.prefix;
    if (new RegExp(`<${x}sheetProtection\\s[^>]*\\bsheet\\s*=\\s*["'](?:1|true)["']`).test(sheet.text)) needsApp('the sheet is protected');
    if (!inside(sheet.used, index, row, col)) needsApp('outside the used range');
    for (const b of blocked) if (inside(b.rect, index, row, col)) needsApp(b.why);
    if (sheet.arrays.some((a) => inside(a, index, row, col))) needsApp('a cell of an array or spilled formula');
    if (sheet.formulas.some((f) => f.row === row && f.col === col)) needsApp('the cell holds a formula');
    for (const [, ref] of sheet.text.matchAll(new RegExp(`<${x}mergeCell\\s+ref="([^"]*)"`, 'g'))) {
      const m = rect(index, ref!);
      if (inside(m, index, row, col) && (m.r1 !== row || m.c1 !== col)) needsApp('a merged cell other than the first');
    }
    const { type, body } = content(t.value, x);
    const cell = sheet.cells.get(`${row},${col}`);
    if (cell !== undefined) {
      if (/\s(?:vm|cm)=/.test(cell.attributes)) needsApp('a cell with a rich value');
      const start = `<${x}c${withoutType(cell.attributes)}${type}`;
      put(sheet.part, { from: cell.from, to: cell.to, text: bytesOf(body === '' ? `${start}/>` : `${start}>${body}</${x}c>`), kind: 'cell' });
      continue;
    }
    // The cell is empty and has no element yet. It takes the format of its row, or else of its column.
    const line = sheet.rows.get(row) ?? needsApp('a row that the file does not hold');
    const [first, last] = (attribute(line.attributes, 'spans') ?? `${col}:${col}`).split(' ')[0]!.split(':').map(Number) as [number, number];
    if (col < first || col > last) needsApp('a cell outside the span of its row');
    const columns = [...sheet.text.matchAll(new RegExp(`<${x}col\\s([^>]*)>`, 'g'))].map((m) => m[1]!);
    const holds = columns.find((c) => Number(attribute(c, 'min')) <= col && Number(attribute(c, 'max')) >= col);
    const style = attribute(line.attributes, 'customFormat') === '1' ? attribute(line.attributes, 's') : attribute(holds ?? '', 'style');
    const from = line.at.find((c) => c.col > col)?.from ?? line.end;
    if (body !== '') put(sheet.part, { from, to: from, text: bytesOf(`<${x}c r="${t.ref}"${style === undefined ? '' : ` s="${style}"`}${type}>${body}</${x}c>`), kind: 'cell' });
  }

  const all = sheets.flatMap((s) => s?.formulas ?? []);
  const found = dependants(all, targets.map((t) => t.at));
  const calc = new RegExp(`<${p}calcPr(?=[\\s/>])([^>]*?)(/?)>`).exec(workbook);
  if (found.size > 0 && attribute(calc?.[1] ?? '', 'calcMode') === 'manual') needsApp('the workbook calculates by hand');
  const derived: string[] = [];
  for (const [i, sheet] of sheets.entries()) {
    if (sheet === undefined) continue;
    const areas = [...found].filter((f) => f.sheet === i).map((f) => f.out);
    if (areas.length > 0) clear(sheet, areas, put, derived);
  }
  if (derived.length > 0) flag(workbook, p, calc, (span) => put(root, span));

  const manifest: ChangedSpan[] = [];
  const parts = new Map<string, Buffer>();
  for (const [name, list] of spans) {
    list.sort((a, b) => a.from - b.from);
    const text = name === root ? workbook : sheets.find((s) => s?.part === name)!.text;
    // Written piece by piece into one buffer: a large sheet is not held a third time.
    const out = Buffer.allocUnsafe(list.reduce((n, x) => n + x.text.length - (x.to - x.from), text.length));
    let [at, size] = [0, 0];
    for (const x of list) {
      if (x.from < at) no('invalid_value: one cell named twice');
      size += out.write(text.slice(at, x.from), size, 'latin1');
      manifest.push({ part: name, was: [x.from, x.to], now: [size, size + x.text.length], kind: x.kind });
      size += out.write(x.text, size, 'latin1');
      at = x.to;
    }
    out.write(text.slice(at), size, 'latin1');
    parts.set(name, out);
  }
  return { bytes: replaceParts(zip, parts), manifest, derived };
}

/** Takes away the stored value and its type from the cells of these areas. The formula and the format stay. */
function clear(sheet: Sheet, areas: readonly Rect[], put: (part: string, span: Span) => void, derived: string[]): void {
  const x = sheet.prefix;
  const single = new Set(areas.filter((a) => a.r1 === a.r2 && a.c1 === a.c2).map((a) => key(a.sheet, a.r1, a.c1)));
  const wide = areas.filter((a) => a.r1 !== a.r2 || a.c1 !== a.c2);
  const tag = new RegExp(`<${x}(row|c)(?=[\\s/>])([^>]*)>`, 'g');
  tag.lastIndex = sheet.text.indexOf(`<${x}sheetData`);
  const close = `</${x}c>`;
  let [row, col] = [0, 0];
  for (let m = tag.exec(sheet.text); m !== null; m = tag.exec(sheet.text)) {
    const attributes = m[2]!;
    if (m[1] === 'row') {
      row = Number(attribute(attributes, 'r') ?? row + 1);
      col = 0;
      continue;
    }
    const given = /(?:^|\s)r="([A-Z]+)/.exec(attributes);
    col = given === null ? col + 1 : colOf(given[1]!);
    const head = tag.lastIndex;
    if (attributes.endsWith('/')) continue;
    const to = sheet.text.indexOf(close, head) + close.length;
    tag.lastIndex = to;
    if (!single.has(key(areas[0]!.sheet, row, col)) && !wide.some((a) => inside(a, a.sheet, row, col))) continue;
    const type = /\s+t\s*=\s*(?:"[^"]*"|'[^']*')/.exec(attributes);
    const value = new RegExp(`<${x}v(?:\\s[^>]*)?(?:/>|>[^<]*</${x}v>)`).exec(sheet.text.slice(head, to));
    if (value === null) continue;
    if (type !== null) {
      const from = m.index + `<${x}c`.length + type.index;
      put(sheet.part, { from, to: from + type[0].length, text: '', kind: 'cached_value' });
    }
    put(sheet.part, { from: head + value.index, to: head + value.index + value[0].length, text: '', kind: 'cached_value' });
    derived.push(`${sheet.name}!${attribute(attributes, 'r') ?? `R${row}C${col}`}`);
  }
}

/** Asks the app to work out everything when it opens the file. */
function flag(workbook: string, p: string, calc: RegExpExecArray | null, put: (span: Span) => void): void {
  if (calc !== null) {
    const old = /\s+fullCalcOnLoad\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(calc[1]!);
    if (old !== null && ['1', 'true'].includes(old[1] ?? old[2]!)) return;
    const base = calc.index + `<${p}calcPr`.length;
    const from = old === null ? base + calc[1]!.trimEnd().length : base + old.index;
    put({ from, to: old === null ? from : from + old[0].length, text: ' fullCalcOnLoad="1"', kind: 'calc_flag' });
    return;
  }
  const after = ['definedNames', 'externalReferences', 'functionGroups', 'sheets'].map((n) => `</${p}${n}>`).find((n) => workbook.includes(n))!;
  const from = workbook.indexOf(after) + after.length;
  put({ from, to: from, text: `<${p}calcPr fullCalcOnLoad="1"/>`, kind: 'calc_flag' });
}

if (import.meta.main) {
  const [input, output, changes] = process.argv.slice(2);
  try {
    const result = apply(readFileSync(input!), JSON.parse(changes!) as Edit[]);
    writeFileSync(output!, result.bytes, { flag: 'wx' });
    console.log(JSON.stringify({ ok: true, manifest: result.manifest, derived: result.derived.length }));
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    console.log(JSON.stringify({ ok: false, why: error.message }));
  }
}
