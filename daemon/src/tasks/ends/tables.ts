import type { RuleCheck, TaskJson } from '../schema/types.ts';
import { checksOf } from '../rules/held.ts';
import { hostsIn } from '../teach/words.ts';
import { mended } from './checks.ts';
import { measureOf } from './measure.ts';
import { IS_PRICE, type Result, type ResultRow, isSameField } from './rows.ts';

/** What code reads of a task: its rules, its places and what its result shows. */
type Of = Pick<TaskJson, 'rules' | 'sources' | 'result'>;
/** A table of an answer, with the lines of the text in which it stands. */
interface Table {
  /** The line of the heads, and the one behind the last row. */
  from: number;
  to: number;
  heads: string[];
  rows: { line: string; cells: string[] }[];
}

const FENCE = /^ {0,3}(?:```|~~~)/u;
const RULE = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/u;
function cellsOf(line: string): string[] {
  const cells = line
    .trim()
    .replace(/^\|/u, '')
    .replace(/(?<!\\)\|$/u, '')
    .split(/(?<!\\)\|/u);
  return cells.map((c) => c.replaceAll('\\|', '|').trim());
}
/** The words of a cell as they are read: without the marks for bold, code and links. */
const plainly = (cell: string): string =>
  cell
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[*`]|(?<!\p{L})_|_(?!\p{L})|~~/gu, '')
    .replace(/<br\s*\/?>/giu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();

/** The tables of an answer. What stands in a block of code is none. */
export function tablesIn(lines: readonly string[]): Table[] {
  const all: Table[] = [];
  let isCode = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (FENCE.test(line)) isCode = !isCode;
    const next = lines[i + 1] ?? '';
    if (isCode || !line.includes('|') || !next.includes('-') || !RULE.test(next)) continue;
    const heads = cellsOf(line);
    if (heads.length < 2 || cellsOf(next).length !== heads.length) continue;
    const rows: Table['rows'] = [];
    let to = i + 2;
    for (; (lines[to] ?? '').includes('|'); to += 1) {
      const row = lines[to] ?? '';
      rows.push({ line: row, cells: cellsOf(row) });
    }
    all.push({ from: i, to, heads, rows });
    i = to - 1;
  }
  return all;
}

/** "Price (EUR)": the unit of a column stands in its head. */
const HEAD = /^(.*?)\s*[([]([^)\]]{1,12})[)\]]$/u;
const headOf = (head: string): { name: string; unit?: string } => {
  const [, name, unit] = HEAD.exec(plainly(head)) ?? [];
  return name === undefined || unit === undefined || name === '' ? { name: plainly(head) } : { name, unit };
};
const TOTAL =
  /^(?:grand |full |whole )?total(?: (?:price|cost|fare))?$|^(?:price|cost|fare),? total$|^gesamt(?:preis)?$/iu;
const BEFORE_TAX = /(?<!\p{L})(?:before|excl\p{L}*|without|plus|ohne|zzgl)(?!\p{L})/iu;

/** The place of the task that a row names, by its name or by an address in it. */
function sourceOf(cells: readonly string[], sources: TaskJson['sources']): string | undefined {
  const said = cells.map((c) => plainly(c).toLowerCase());
  const byName = sources.filter((s) => said.includes(s.label.toLowerCase()));
  const hosts = cells.flatMap((c) => hostsIn(c).map(({ host }) => host.replace(/^www\./u, '')));
  const byHost = sources.filter((s) => {
    const host = s.origin === undefined ? null : URL.parse(s.origin)?.hostname.replace(/^www\./u, '');
    return hosts.some((h) => h === host || h.endsWith(`.${host ?? ' '}`));
  });
  const named = byName.length > 0 ? byName : byHost;
  return named.length === 1 ? named[0]?.id : undefined;
}

/** The fields that the task speaks of: what its result shows, and what a rule compares. */
function fieldsOf({ rules, sources, result }: Of): string[] {
  const of = (c: RuleCheck): string[] =>
    'field' in c ? [c.field] : c.kind === 'order' ? c.by.map((b) => b.field) : [];
  return [...(result.fields ?? []), ...rules.flatMap((r) => checksOf(r, sources).flatMap(of))];
}

/** What code writes where a row does not say what it has to show. It counts as nothing. */
const NOT_GIVEN = 'not given';
/** The rows that a table holds. Null: it is about something else, such as the places that were not looked at. */
function readTable(table: Table, n: number, task: Of): Result | null {
  const heads = table.heads.map(headOf);
  const known = fieldsOf(task);
  const isOurs = heads.some(
    ({ name }) =>
      TOTAL.test(name) || IS_PRICE.has(name.toLowerCase()) || known.some((f) => isSameField(f, name)),
  );
  if (!isOurs) return null;
  const rows = table.rows.map(({ cells }, i): ResultRow => {
    const fields: ResultRow['fields'] = {};
    let total: ResultRow['total'];
    for (const [at, { name, unit }] of heads.entries()) {
      const text = plainly(cells[at] ?? '');
      if (text === '' || text === NOT_GIVEN || /^[-–—?]+$/u.test(text)) continue;
      const value = unit !== undefined && /^[\d.,\s]+$/u.test(text) ? `${text} ${unit}` : text;
      fields[name] = value;
      const m = TOTAL.test(name) ? measureOf(value) : null;
      if (m !== null)
        total = {
          ...{ amount: String(m.value), currency: m.unit },
          taxes: BEFORE_TAX.test(`${unit ?? ''} ${text}`) ? 'before' : 'in',
        };
    }
    return {
      ...{ id: `${n}.${i}`, kind: `table ${n}`, fields },
      source: sourceOf(cells, task.sources) ?? plainly(cells.find((c) => plainly(c) !== '') ?? ''),
      ...(total === undefined ? {} : { total }),
    };
  });
  const hasTotal = heads.some(({ name }) => TOTAL.test(name));
  return { rows, fields: [...heads.map(({ name }) => name), ...(hasTotal ? ['price'] : [])] };
}

/** What an answer holds in its tables. Null: there is no row in it that code can read. */
export function resultIn(text: string, task: Of): Result | null {
  const all = tablesIn(text.split('\n')).flatMap((t, n) => readTable(t, n, task) ?? []);
  const [first, ...others] = all;
  if (first === undefined) return null;
  return {
    rows: all.flatMap((r) => r.rows),
    // What every table shows. A field that one of them leaves out is not shown.
    fields: first.fields.filter((f) => others.every((o) => o.fields.some((x) => isSameField(x, f)))),
  };
}

const NUMBER = /^(?:#|no\.?|nr\.?|rank|rang)$/iu;
/** A first column that only counts the rows goes on counting them. */
function counted(table: Table, rows: Table['rows']): string[] {
  const isCounting =
    NUMBER.test(plainly(table.heads[0] ?? '')) &&
    table.rows.every(({ cells }, i) => plainly(cells[0] ?? '').replace(/\.$/u, '') === String(i + 1));
  return rows.map(({ line }, i) => (isCounting ? line.replace(/\d+/u, String(i + 1)) : line));
}
const isLong = ({ heads, rows }: Table): boolean => rows.some(({ cells }) => cells.length > heads.length);
/** A line of a table with these cells behind its last one. One that has fewer than the head is filled up first. */
function longer(line: string, has: number, wants: number, cells: readonly string[]): string {
  const row = line.trimEnd();
  const more = [...Array.from({ length: Math.max(0, wants - has) }, () => ''), ...cells];
  const said = more.map((c) => ` ${c.replaceAll('|', '\\|')}`).join(' |');
  return /(?<!\\)\|$/u.test(row) ? `${row}${said} |` : `${row} |${said}`;
}
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * An answer as the owner's rules want it (rule 31): rows left out and put in their order, and a column for what has to be
 * shown and is not there, with a line under the table that says so. No word of a row changes. What a new column holds
 * nobody has said, and it says that: the rule on it stays one that was not kept.
 */
export function mendedText(text: string, task: Of): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let at = 0;
  for (const [i, table] of tablesIn(lines).entries()) {
    const read = readTable(table, i, task);
    if (read === null) continue;
    const { result, said } = mended(task, read);
    // Behind a row with more cells than heads, a new one would stand under no head.
    const isFixed = isLong(table) || result.rows.length === 0;
    const added = isFixed ? [] : result.fields.slice(read.fields.length);
    const done = said.filter(({ did }) => did !== 'added' || added.length > 0);
    if (done.length === 0) continue;
    const rows = result.rows.flatMap((r) => table.rows[read.rows.findIndex((x) => x.id === r.id)] ?? []);
    const what = [...new Set(done.map(({ words }) => words))];
    out.push(...lines.slice(at, table.from));
    const n = table.heads.length;
    const wide = (line: string, has: number, cell: (field: string) => string): string =>
      added.length === 0 ? line : longer(line, has, n, added.map(cell));
    if (rows.length > 0)
      out.push(
        wide(lines[table.from] ?? '', n, capital),
        wide(lines[table.from + 1] ?? '', n, () => '---'),
        ...counted(table, rows).map((line, k) => wide(line, rows[k]?.cells.length ?? n, () => NOT_GIVEN)),
        '',
      );
    out.push(`${capital(what.join(', '))}.`);
    if ((lines[table.to] ?? '').trim() !== '') out.push('');
    at = table.to;
  }
  return at === 0 ? text : [...out, ...lines.slice(at)].join('\n');
}
