import ts from 'typescript';

/** The columns that say when, and the ids, which are made of the time. `at` is one in the tables of `BY_AT` alone. */
const COLUMN = /(?:\b(\w+)\s*\.\s*)?\b(id|created_at|ended_at|at|run_id|message_id|card_id)\b(?!\s*[.(])/g;
/** The id of a run, a message or a card, in whatever table it stands. */
const REFERS: ReadonlySet<string> = new Set(['run_id', 'message_id', 'card_id']);
const TABLE =
  /\b(?:FROM|JOIN|UPDATE)\s+(\w+)(?:\s+INDEXED\s+BY\s+\w+)?(?:\s+(?:AS\s+)?(?!(?:WHERE|INNER|JOIN|CROSS|LEFT|ORDER|ON|SET|INDEXED|GROUP|LIMIT|UNION|USING)\b)([a-z]\w*))?/g;
/** What was outside, and has nothing but the time that is given there. */
const BY_AT = 'contact_times';
const isOurs = (table: string): boolean =>
  ['messages', 'runs', 'cards', 'approvals', 'kept_back'].includes(table);
/** A part of a statement can leave out the tables. These are what they are called wherever such a part is used. */
const CALLED = new Set(['m', 'r', 'messages', 'runs', 'cards']);

/** What stands between two brackets, and in none that lie in it. The whole statement is one as well. */
interface Group {
  from: number;
  to: number;
  above: Group | null;
  tables: { name: string; isOurs: boolean; isByAt: boolean }[];
}

/** The same length without what is no code of it: texts, and notes to the reader. */
const bare = (sql: string): string => sql.replace(/'[^']*'|--[^\n]*/g, (x) => ' '.repeat(x.length));

function groupsOf(sql: string): (at: number) => Group {
  const whole: Group = { from: -1, to: sql.length, above: null, tables: [] };
  const all = [whole];
  let open = whole;
  for (let i = 0; i < sql.length; i++) {
    if (sql[i] === '(') all.push((open = { from: i, to: sql.length, above: open, tables: [] }));
    else if (sql[i] === ')' && open.above !== null) {
      open.to = i;
      open = open.above;
    }
  }
  const at = (n: number): Group => all.findLast((g) => g.from < n && n < g.to) ?? whole;
  for (const m of sql.matchAll(TABLE))
    at(m.index).tables.push({ name: m[2] ?? m[1] ?? '', isOurs: isOurs(m[1] ?? ''), isByAt: m[1] === BY_AT });
  // `(SELECT ... FROM messages) x`: what x gives is of messages.
  for (const g of all.toReversed()) {
    const [, name] = /^\)\s*(?:AS\s+)?([a-z]\w*)/.exec(sql.slice(g.to)) ?? [];
    if (name !== undefined && g.above !== null && g.tables.length > 0)
      g.above.tables.push({ name, isOurs: g.tables.some((t) => t.isOurs), isByAt: false });
  }
  return at;
}

function isOfOurs(from: Group, table: string | undefined, column: string | undefined): boolean {
  if (column === 'at') return from.tables.some((t) => t.isByAt && (table === undefined || t.name === table));
  for (let g: Group | null = from; g !== null; g = g.above) {
    const there = g.tables.filter((t) => table === undefined || t.name === table);
    if (there.length > 0) return there.some((t) => t.isOurs);
  }
  return table !== undefined && CALLED.has(table);
}

/** `AND id < ?` in a part that names no table: whose id it is, the part cannot say, so it counts. `<id>` in a text is none. */
const isLooseId = (sql: string, m: RegExpExecArray): boolean =>
  m[0] === 'id' &&
  sql.search(TABLE) < 0 &&
  (/^\s*[<>]=?\s*[?(\d]/.test(sql.slice(m.index + 2)) || /[?)\d]\s*[<>]=?\s+$/.test(sql.slice(0, m.index))) &&
  sql[m.index - 1] !== '<';

/** Where a statement takes a message, a run or a card by its time or its id: its order, the first or the last, and what is before. */
export function byTimeInSql(statement: string): string[] {
  const sql = bare(statement);
  const groupAt = groupsOf(sql);
  const found: string[] = [];
  const orders = [...sql.matchAll(/\bORDER\s+BY\b/g)].map(({ index }) => {
    const { to } = groupAt(index);
    const text = sql.slice(index, to);
    const limit = text.search(/\bLIMIT\b/);
    return { from: index, to: limit < 0 ? to : index + limit, isFound: false };
  });
  for (const m of sql.matchAll(COLUMN)) {
    const group = groupAt(m.index);
    const isSure = isOfOurs(group, m[1], m[2]);
    if (!isSure && !REFERS.has(m[2] ?? '') && !isLooseId(sql, m)) continue;
    const order = orders.find((o) => o.from < m.index && m.index < o.to);
    // An order by one of the others only keeps a list the same each time.
    if (order !== undefined && !isSure) continue;
    // `run_id = ? DESC` puts those of one run first, and says nothing of when.
    if (order !== undefined && /^\s*=/.test(sql.slice(m.index + m[0].length))) continue;
    if (order !== undefined) {
      if (!order.isFound) found.push(sql.slice(order.from, order.to));
      order.isFound = true;
      continue;
    }
    let [from, to] = [m.index, m.index + m[0].length];
    const [, pick] = /\b(max|min)\s*\(\s*$/.exec(sql.slice(0, from)) ?? [];
    if (pick !== undefined && /^\s*\)/.test(sql.slice(to))) {
      found.push(`${pick}(${m[0]})`);
      continue;
    }
    // `(ended_at, id) > (?, ?)` and `ifnull(ended_at, created_at) >= ?` compare it as well.
    for (
      let g = group;
      g.above !== null && !/^\s*(?:SELECT|WITH)\b/.test(sql.slice(g.from + 1));
      g = g.above
    ) {
      if (/[<>=]|\b(?:AND|OR|WHERE|WHEN)\b/.test(sql.slice(g.from, from) + sql.slice(to, g.to))) break;
      from = g.from - (/\w*$/.exec(sql.slice(0, g.from))?.[0].length ?? 0);
      to = g.to + 1;
    }
    const before = /(?:(?<![<>])(?:<=?|>=?)|\bBETWEEN)\s*$/.exec(sql.slice(0, from))?.[0];
    const after = /^\s*(?:[-+]\s*\S+\s*)?(<=?(?!>)|>=?|BETWEEN\b)/.exec(sql.slice(to))?.[1];
    const what = sql.slice(from, to);
    if (after !== undefined) found.push(`${what} ${after}`);
    else if (before !== undefined) found.push(`${before.trim()} ${what}`);
  }
  return [...new Set(found.map((x) => x.replace(/\s+/g, ' ').trim()))];
}

const COMPARES = new Set([
  ...[ts.SyntaxKind.LessThanToken, ts.SyntaxKind.LessThanEqualsToken],
  ...[ts.SyntaxKind.GreaterThanToken, ts.SyntaxKind.GreaterThanEqualsToken],
]);
/**
 * A time that was first given a name: `const at = run.createdAt`, or `const { createdAt: at } = run`. The nearest
 * declaration above counts. One that goes through a field, an argument or a function of its own is not seen.
 */
function namedTime(name: ts.Identifier): string | null {
  /** Undefined: it is not declared here. Null: it is, and is no time. */
  const declaredBy = (d: ts.VariableDeclaration | ts.ParameterDeclaration): string | null | undefined => {
    if (ts.isIdentifier(d.name)) {
      if (d.name.text !== name.text) return undefined;
      const isWithin = d.pos <= name.pos && name.end <= d.end;
      return d.initializer === undefined || isWithin ? null : timeIn(d.initializer);
    }
    for (const x of d.name.elements) {
      if (ts.isOmittedExpression(x) || x.name.getText() !== name.text) continue;
      const from = (x.propertyName ?? x.name).getText();
      return /^(?:created|ended)(?:At|_at)$/.test(from) ? from : null;
    }
    return undefined;
  };
  for (let at: ts.Node = name.parent; ; at = at.parent) {
    const here =
      ts.isBlock(at) || ts.isSourceFile(at) || ts.isCaseOrDefaultClause(at)
        ? at.statements.flatMap((x) => (ts.isVariableStatement(x) ? x.declarationList.declarations : []))
        : ts.isFunctionLike(at)
          ? at.parameters.filter((x) => ts.isParameter(x))
          : ts.isForStatement(at) || ts.isForOfStatement(at)
            ? [at.initializer].flatMap((x) =>
                x !== undefined && ts.isVariableDeclarationList(x) ? x.declarations : [],
              )
            : [];
    for (const d of here) {
      const found = declaredBy(d);
      if (found !== undefined) return found;
    }
    if (ts.isSourceFile(at)) return null;
  }
}
/** `run.createdAt`, `Number(row['created_at'])`, and the id of what is called a run or a message. */
function timeIn(e: ts.Expression): string | null {
  if (ts.isCallExpression(e) && e.expression.getText() === 'Number' && e.arguments[0] !== undefined)
    return timeIn(e.arguments[0]);
  if (ts.isElementAccessExpression(e) && ts.isStringLiteral(e.argumentExpression))
    return /^(?:created|ended)_at$/.test(e.argumentExpression.text) ? e.argumentExpression.text : null;
  if (ts.isIdentifier(e)) return namedTime(e);
  if (!ts.isPropertyAccessExpression(e)) return null;
  if (/^(?:created|ended)At$/.test(e.name.text)) return e.name.text;
  return e.name.text === 'id' && /run|message|msg/i.test(e.expression.getText()) ? 'id' : null;
}

/** Every place of a file that takes a message, a run or a card by its time or its id, in a statement or in code. */
export function byTimeIn(file: string, source: string): string[] {
  const found: string[] = [];
  const visit = (x: ts.Node): void => {
    if (ts.isStringLiteralLike(x)) found.push(...byTimeInSql(x.text));
    else if (ts.isTemplateExpression(x))
      found.push(...byTimeInSql([x.head.text, ...x.templateSpans.map((s) => s.literal.text)].join('?')));
    else if (ts.isBinaryExpression(x)) {
      const [left, right] = [timeIn(x.left), timeIn(x.right)];
      const isOrder = x.operatorToken.kind === ts.SyntaxKind.MinusToken && left !== null && left === right;
      if (isOrder || (COMPARES.has(x.operatorToken.kind) && (left ?? right) !== null))
        found.push(x.getText().replace(/\s+/g, ' '));
    }
    ts.forEachChild(x, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
  return found;
}
