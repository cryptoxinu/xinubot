import type { Finding } from './lib.ts';

/** The package with the database of the apps. */
export const STORE = /^apps\/shared\/Packages\/XinuStore\/Sources\/.*\.swift$/;

/**
 * Every text column of that database: whether it is sealed, or lies open because statements look for it. Open are ids,
 * kinds, states and signatures, and never a word of the owner or of a bot. A new column gets its place here.
 */
const COLUMNS: Record<string, { sealed: readonly string[]; open: readonly string[] }> = {
  threads: { sealed: ['json'], open: ['id'] },
  events: { sealed: ['json'], open: ['thread_id', 'type'] },
  messages: { sealed: ['json'], open: ['id', 'thread_id', 'position', 'role', 'client_op_id', 'run_id'] },
  cards: { sealed: ['json'], open: ['id', 'thread_id', 'position', 'kind', 'state'] },
  bots: { sealed: ['slug', 'json'], open: [] },
  drafts: { sealed: ['json'], open: ['id', 'card_id'] },
  owner_state: { sealed: ['json'], open: ['key'] },
  runs: { sealed: ['reason', 'progress'], open: ['id', 'thread_id', 'state', 'needs'] },
  asides: { sealed: ['bot'], open: ['run_id', 'thread_id'] },
  actions: { sealed: [], open: ['id', 'state'] },
  outbox: {
    sealed: ['route', 'body'],
    open: ['client_op_id', 'kind', 'state', 'last_error', 'thread_id', 'card_id'],
  },
  ledger: { sealed: [], open: ['id', 'kind', 'refs', 'proof'] },
  composer: { sealed: ['json', 'other'], open: ['thread_id'] },
  half_written: { sealed: ['json'], open: ['card_id', 'thread_id'] },
  ordered_tries: { sealed: [], open: ['card_id'] },
  link: { sealed: ['inbox'], open: ['pairing', 'device'] },
  history: { sealed: [], open: ['thread_id'] },
  views: { sealed: ['json', 'state'], open: ['id', 'thread_id'] },
  kept_views: { sealed: ['json'], open: [] },
  house: { sealed: ['json'], open: [] },
  permissions: { sealed: ['json'], open: [] },
  lists: { sealed: ['name', 'json'], open: [] },
  quick: { sealed: ['json'], open: [] },
  // Digests, which the names of the files on the disk say too. What a file is called is in the text.
  originals: { sealed: ['json'], open: ['sha256', 'copy'] },
  uploads: { sealed: [], open: ['sha256'] },
  // SQLite's own list of the tables, whose names are written in this code.
  sqlite_master: { sealed: [], open: ['name', 'type'] },
  vault_items: { sealed: ['json'], open: ['id'] },
  vault_kept: { sealed: ['json'], open: ['id'] },
  vault_state: { sealed: ['said'], open: [] },
};

/** `Link` is made of a whole row, and reads its `inbox` elsewhere. */
const WHOLE_ROWS = new Set(['link']);

const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

/** The strings of a Swift file with where each begins. What is put into one and what it quotes itself is blanked. */
function* strings(swift: string): Generator<{ at: number; text: string }> {
  for (const m of swift.matchAll(/\/\/[^\n]*|"""([\s\S]*?)"""|"((?:\\.|[^"\\\n])*)"/g)) {
    const text = m[1] ?? m[2];
    if (text === undefined) continue;
    const at = m.index + (m[1] === undefined ? 1 : 3);
    yield { at, text: text.replace(/\\\([^()]*(?:\([^()]*\)[^()]*)*\)|'[^']*'/g, blank) };
  }
}

/** Parts of a list, without cutting inside brackets. */
function parts(list: string): string[] {
  const found = [''];
  let depth = 0;
  for (const c of list) {
    if (c === ',' && depth === 0) found.push('');
    else {
      depth += c === '(' ? 1 : c === ')' ? -1 : 0;
      found.push((found.pop() ?? '') + c);
    }
  }
  return found.map((part) => part.trim());
}

/** The text columns that a statement of the schema makes, by table. */
function made(sql: string): { table: string; column: string; at: number }[] {
  const one = /\bCREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(\w+)|\bALTER\s+TABLE\s+(\w+)\s+ADD\b/i.exec(sql);
  const table = one?.[1] ?? one?.[2];
  if (one === null || table === undefined) return [];
  const rest = sql.slice(one.index + one[0].length);
  // Also one without a type, which SQLite takes for any value.
  return [
    ...rest.matchAll(/(?:^|[(,]|\bCOLUMN\s)\s*(\w+)(?=\s+(?:TEXT|VARCHAR|CHAR|CLOB|JSON|ANY)\b)/gi),
  ].map((m) => ({
    table,
    column: m[1] ?? '',
    at: one.index + one[0].length + m.index + m[0].length - (m[1] ?? '').length,
  }));
}

/** Where a statement touches a sealed column without `opened` or `sealed`. */
function* bare(sql: string): Generator<{ at: number; column: string }> {
  // A new row: each sealed column has a sealed value, or none.
  const row =
    /\bINTO\s+\w+\s*\(([^()]*)\)\s*VALUES\s*\(((?:[^()]|\([^()]*\))*)\)/i.exec(sql) ??
    // A single projection in a migration. Leave the source expressions for the read checks below.
    (/\b(?:UNION|INTERSECT|EXCEPT)\b/i.test(sql)
      ? null
      : /\bINTO\s+\w+\s*\(([^()]*)\)\s*SELECT\s+([\s\S]+?)\s+FROM\b/i.exec(sql));
  const target = row === null ? undefined : /\bINTO\s+(\w+)/i.exec(row[0])?.[1]?.toLowerCase();
  // The projection reads from the source tables. Its destination has its own write rules.
  const projection = row?.[0].search(/\bSELECT\b/i) ?? -1;
  let statement = sql;
  if (row !== null && projection >= 0) {
    const start = row.index + projection;
    const rest = sql.slice(start);
    const end = rest.search(/\b(?:ON\s+CONFLICT|RETURNING)\b/i);
    const source = end < 0 ? rest : rest.slice(0, end);
    for (const { at, column } of bare(source)) yield { at: start + at, column };
    statement = sql.slice(0, start) + blank(source) + rest.slice(source.length);
  }
  const tables = [...statement.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+(\w+)/gi)]
    .map((m) => ({ name: m[1]?.toLowerCase() ?? '', at: m.index }))
    .filter(({ name }) => Object.hasOwn(COLUMNS, name));
  const named = (tables.length > 0 ? tables.map((t) => t.name) : Object.keys(COLUMNS)).map(
    (name) => COLUMNS[name] ?? { sealed: [], open: [] },
  );
  const open = new Set(named.flatMap((t) => t.open));
  const sealed = [...new Set(named.flatMap((t) => t.sealed))].filter((column) => !open.has(column));

  for (const m of statement.matchAll(/\bSELECT\s+(?:\w+\.)?\*\s+FROM\s+(\w+)/gi)) {
    const table = m[1]?.toLowerCase() ?? '';
    if ((COLUMNS[table]?.sealed.length ?? 0) > 0 && !WHOLE_ROWS.has(table))
      yield { at: m.index, column: '*' };
  }

  const names = sealed.join('|');
  let left = statement;
  const drop = (pattern: RegExp): void => {
    left = left.replace(pattern, blank);
  };
  if (row !== null) {
    const written = target === undefined ? sealed : (COLUMNS[target]?.sealed ?? sealed);
    const values = parts(row[2] ?? '');
    for (const [i, column] of parts(row[1] ?? '').entries()) {
      if (
        written.includes(column.toLowerCase()) &&
        !/^(?:sealed\s*\((?:[^()]|\([^()]*\))*\)|NULL)$/i.test(values[i] ?? '')
      ) {
        yield { at: row.index, column };
      }
    }
    drop(/\bINTO\s+\w+\s*\([^()]*\)/i);
    // The two inputs must be copies of the same sealed column, never a fallback literal.
    if (target !== undefined && Object.hasOwn(COLUMNS, target)) {
      const update = String.raw`\bON\s+CONFLICT\s*\(\w+\)\s+DO\s+UPDATE\s+SET\s+`;
      for (const column of written) {
        const kept = `(?:${target}\\.)?${column}`;
        const incoming = `excluded\\.${column}`;
        const pair = `(?:${kept}\\s*,\\s*${incoming}|${incoming}\\s*,\\s*${kept})`;
        drop(new RegExp(`${update}${column}\\s*=\\s*coalesce\\(\\s*${pair}\\s*\\)\\s*$`, 'i'));
      }
    }
  }
  if (sealed.length === 0) return;
  drop(new RegExp(`\\bopened\\s*\\(\\s*(?:\\w+\\.)?(?:${names})\\s*\\)`, 'gi'));
  drop(new RegExp(`\\bAS\\s+(?:${names})\\b`, 'gi'));
  drop(new RegExp(`\\b(\\w+)\\s*=\\s*excluded\\.\\1\\b`, 'gi'));
  drop(new RegExp(`\\b(?:${names})\\s*=\\s*(?:sealed\\s*\\(|NULL\\b)`, 'gi'));
  drop(new RegExp(`\\b(?:${names})\\s+IS\\s+(?:NOT\\s+)?NULL\\b`, 'gi'));
  for (const m of left.matchAll(new RegExp(`\\b(${names})\\b`, 'gi'))) {
    yield { at: m.index, column: m[1] ?? '' };
  }
}

const IS_SQL =
  /\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|WHERE|RETURNING|FROM)\b|\b(?:opened|sealed)\s*\(/i;

/**
 * SQL of the apps that reads or writes a text which has to be sealed as it lies there. On an iPhone, where nothing is
 * sealed, it would work, and on a Mac it would show nothing or leave words open on the disk.
 */
export function sealedSql(file: string, swift: string): Finding[] {
  const findings: Finding[] = [];
  const find = (at: number, note: string): void => {
    findings.push({ rule: 'seal', file, line: swift.slice(0, at).split('\n').length, note });
  };
  for (const { at, text } of strings(swift)) {
    if (!IS_SQL.test(text)) continue;
    let start = 0;
    for (const sql of text.split(';')) {
      const from = at + start;
      start += sql.length + 1;
      if (/^\s*(?:CREATE|ALTER)\b/i.test(sql)) {
        for (const { table, column, at: where } of made(sql)) {
          const known = COLUMNS[table];
          if (known === undefined || ![...known.sealed, ...known.open].includes(column)) {
            find(from + where, `say in sealed-sql.ts whether ${table}.${column} is sealed`);
          }
        }
        continue;
      }
      for (const { at: where, column } of bare(sql)) {
        find(from + where, `${column} without opened() or sealed()`);
      }
    }
  }
  return findings;
}
