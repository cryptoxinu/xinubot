/** What the tables of `docs/plan/07-contracts.md` name. */
export interface Contracts {
  tables: Record<string, string[]>;
  events: string[];
  liveEvents: string[];
  routes: { id: string; approvalKey: boolean; transient: boolean }[];
  cards: string[];
  tools: Record<string, { load: string; operations: string[] }>;
  methods: string[];
  /** `table.column` of every column whose mark is `content`. */
  content: string[];
  paths: { path: string; mark: string; tools: string }[];
}

/** The lines from the heading that starts with `from` to the next one of the same level. */
function section(text: string, from: string): string {
  const start = text.indexOf(`\n${from}`);
  if (start < 0) throw new Error(`no section ${from}`);
  const end = text.indexOf('\n## ', start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

/** The rows of the first table after `heading`, without its head. */
function rows(text: string, heading: string): string[][] {
  const at = text.indexOf(heading);
  if (at < 0) throw new Error(`no table ${heading}`);
  const lines = text.slice(at).split('\n');
  const end = lines.findIndex((l, i) => i > 1 && !l.startsWith('|'));
  return lines.slice(2, end < 0 ? undefined : end).map((l) =>
    l
      .replace(/\\\|/g, '\u0000')
      .split('|')
      .slice(1, -1)
      .map((c) => c.replaceAll('\u0000', '|').trim()),
  );
}

const quoted = (s: string): string[] => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');

/** Leaves out what stands in brackets, but not the brackets inside a quoted name. */
function withoutAsides(s: string): string {
  let depth = 0;
  let code = false;
  let out = '';
  for (const c of s) {
    if (c === '`') code = !code;
    if (!code && c === '(') depth++;
    if (depth === 0) out += c;
    if (!code && c === ')') depth--;
  }
  return out;
}

const upTo = (s: string, end: RegExp): string => s.slice(0, end.exec(s)?.index);

function parseTables(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [names = '', cell = ''] of rows(section(text, '## 2. '), '| Table | Columns |')) {
    const list = quoted(upTo(withoutAsides(cell), /[;:]|\.( |$)/));
    for (const t of quoted(names)) out[t] = t.endsWith('_fts') ? [] : list;
  }
  return out;
}

function parseContent(text: string): string[] {
  return rows(section(text, '## 2. '), '| Tables | `content` columns |').flatMap(([, cell = '']) => {
    let table = '';
    return quoted(cell).flatMap((name) => {
      const [t = '', column] = name.split('.');
      if (column === undefined) return [];
      if (t !== '') table = t;
      return [`${table}.${column}`];
    });
  });
}

function parseRoutes(text: string): Contracts['routes'] {
  const part = section(text, '## 4. ');
  const cells = [
    ...rows(part, '| Unauthenticated route | Purpose |'),
    ...rows(part, '| Route | Purpose |'),
  ].map(([cell = '']) => cell);
  return cells.flatMap((cell) => {
    const transient = cell.includes('**T**');
    let last = '';
    return [...cell.matchAll(/`([^`]+)`( \*\*K\*\*)?/g)].map(([, name = '', key]) => {
      const bare = name.replace(/\?.*$/, '');
      // `/split` after `POST /entities/{id}/merge` stands for `POST /entities/{id}/split`.
      const id = bare.startsWith('/') ? last.replace(/\}[^}]*$/, `}${bare}`) : bare;
      last = id;
      return { id, approvalKey: key !== undefined, transient };
    });
  });
}

function parseTools(text: string): Contracts['tools'] {
  const table = rows(section(text, '## 6. '), '| Tool | Load | Effect of each operation | Labels | Lane |');
  return Object.fromEntries(
    table.map(([tool = '', load = '', effects = '']) => {
      const lists = withoutAsides(effects).matchAll(/: ((?:`[^`]+`[ ,]*)+)/g);
      const operations = [...lists].flatMap((m) => quoted(m[1] ?? '')).map((o) => o.replace(/\(.*$/, ''));
      return [quoted(tool)[0] ?? '', { load: load === 'A' ? 'always' : load, operations }];
    }),
  );
}

function parseMethods(text: string): string[] {
  const part = section(text, '## 8. ');
  const served = rows(part, '| Namespace | Operations |').flatMap(([name = '', cell = '']) =>
    quoted(upTo(withoutAsides(cell), /:|\.( |$)/)).map(
      (o) => `${quoted(name)[0] ?? ''}.${o.replace(/\(.*$/, '')}`,
    ),
  );
  const called = [...part.matchAll(/`(daemon\.[a-z_]+)[^`]*`/g)].map((m) => m[1] ?? '');
  return [...served, ...new Set(called.filter((n) => n !== 'daemon.identity'))];
}

export function parseContracts(text: string): Contracts {
  const events = rows(section(text, '## 3. '), '| Type | Payload (main fields) |');
  const names = (live: boolean): string[] =>
    events
      .filter(([, p = '']) => (p.includes('(live only') || p.includes('(live only;') ? live : !live))
      .flatMap(([types = '']) => quoted(types));
  const paths = rows(section(text, '## 12. '), '| Path | Holds | Mark | Tools |');
  return {
    tables: parseTables(text),
    events: names(false),
    liveEvents: names(true),
    routes: parseRoutes(text),
    cards: rows(section(text, '## 5. '), '| Kind | Body | Created by | Owner actions |').flatMap(([k = '']) =>
      quoted(k),
    ),
    tools: parseTools(text),
    methods: parseMethods(text),
    content: parseContent(text),
    paths: paths.flatMap(([cell = '', , mark = '', tools = '']) =>
      quoted(cell).map((path) => ({ path, mark, tools })),
    ),
  };
}
