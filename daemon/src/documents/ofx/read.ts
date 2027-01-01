import type { PlainText } from '../csv/read.ts';
import { Grid, HOLDS, Room, checkPlace } from '../grid.ts';
import { broken, wrong } from '../limits.ts';
import { plural } from '../telling.ts';
import type { Book, Sheet } from '../xlsx/workbook.ts';
import { nodesOf } from './nodes.ts';
import { type Statement, statementsIn } from './statements.ts';

/** A cell: the kind of thing that it holds, and its text. Null for nothing. */
type Cell = [holds: (typeof HOLDS)['number' | 'text' | 'moment'], text: string] | null;

const text = (t: string): Cell => (t === '' ? null : [HOLDS.text, t]);
/**
 * An amount of the form has no signs between its thousands, and a point or a comma before its decimals. What is written
 * otherwise stays a text, so that whoever needs a figure there says that it is none.
 */
function figure(t: string): Cell {
  const [, sign = '', whole = '', part = ''] =
    /^([+-]?)(\d*)(?:[.,](\d*))?$/u.exec(
      t.replace(/^([+-]?\d{1,3}(?:,\d{3})+)(?=\.)/u, (n) => n.replaceAll(',', '')),
    ) ?? [];
  if (whole === '' && part === '') return text(t);
  const digits = `${whole.replace(/^0+(?=\d)/u, '') || '0'}${part === '' ? '' : `.${part}`}`;
  return [HOLDS.number, sign === '-' && /[1-9]/u.test(digits) ? `-${digits}` : digits];
}
/** `20240302120000[-5:EST]`: the day as it is where the bank is. */
function day(t: string): Cell {
  const [, y = '', m = '', d = ''] =
    /^(\d{4})(\d{2})(\d{2})(?:\d{4,6})?(?:\.\d+)?(?:\[[^\]]*\])?$/u.exec(t) ?? [];
  const name = `${y}-${m}-${d}`;
  const at = new Date(`${name}T00:00:00Z`);
  return y !== '' && !Number.isNaN(at.getTime()) && at.toISOString().startsWith(name)
    ? [HOLDS.moment, name]
    : text(t);
}

/** Behind so many of its last signs nobody else has an account with the same name. */
const SHOWN = 4;
/** What each account is called: its kind and the end of its number, never the whole number where that is enough. */
function namesOf(all: readonly Statement[]): Map<Statement, string> {
  const numbers = all.map((s) => ({ s, own: s.number.replaceAll(/[^\p{L}\p{N}]/gu, '') }));
  return new Map(
    numbers.map(({ s, own }) => {
      const others = numbers.filter((o) => o.s.what === s.what && o.own !== own).map((o) => o.own);
      let n = SHOWN;
      while (n < own.length && others.some((o) => o.slice(-n) === own.slice(-n))) n++;
      return [s, `${s.what} ${own.slice(-n)}`.trim()];
    }),
  );
}

type Row = readonly Cell[];
const names = (...all: string[]): Row => all.map(text);
/** One sheet: what is said of all of it, a blank row, and the table. */
function sheetOf(name: string, facts: readonly Row[], head: Row, rows: readonly Row[], room: Room): Sheet {
  const shared = { strings: [], formats: [], from1904: false, unverified: false };
  const grid = new Grid(name, shared, room);
  const all = [...facts, ...(facts.length === 0 ? [] : [[]]), head, ...rows];
  all.forEach((cells, i) => {
    checkPlace(i + 1, Math.max(1, cells.length));
    cells.forEach((cell, j) => {
      if (cell !== null) grid.add(i + 1, j + 1, ...cell);
    });
  });
  return { grid, facts: { protected: false, keeps: new Set() } };
}

/**
 * An export of a bank or a broker (.ofx, .qfx) as three tables: the payments, what lies on each account, and what each
 * depot holds. Its columns have names that the trackers of money know, and it is read and never written.
 */
export function readOfx(file: PlainText, today: string): Book {
  const statements = statementsIn(nodesOf(file.bytes.toString('utf8')));
  if (statements.length === 0) throw wrong('the file holds no statement of an account');
  if (statements.some((s) => s.number === '')) throw broken('a statement names no account');
  const called = namesOf(statements);
  const nameOf = (s: Statement): Cell => text(called.get(s) ?? '');
  const room = new Room();
  const sheets = new Map<string, Sheet>();
  const put = (name: string, facts: readonly Row[], head: Row, rows: readonly Row[]): void => {
    if (rows.length > 0) sheets.set(name, sheetOf(name, facts, head, rows, room));
  };

  const [only, ...more] = statements;
  // With several accounts the end of one is not the end of all: those stand in the sheet of the balances.
  const isOne = only !== undefined && more.length === 0 && only.kind !== 'broker' && only.balance !== '';
  put(
    'Transactions',
    isOne
      ? [
          [...names('As of'), day(only.asOf)],
          [...names('Closing balance'), figure(only.balance)],
        ]
      : [],
    names('Account', 'Date', 'Amount', 'Currency', 'Description', 'Reference'),
    statements.flatMap((s) =>
      s.moved.map((m) => [
        ...[nameOf(s), day(m.day), figure(m.amount), text(m.currency), text(m.text), text(m.ref)],
      ]),
    ),
  );
  put(
    'Balances',
    [],
    names('Institution', 'Account', 'Type', 'Balance', 'Currency', 'As of'),
    statements
      .filter((s) => s.balance !== '')
      .map((s) => [
        ...[text(s.institution), nameOf(s), text(s.kind), figure(s.balance), text(s.currency), day(s.asOf)],
      ]),
  );
  put(
    'Positions',
    [],
    names('Account', 'Name', 'Symbol', 'Quantity', 'Price', 'Market value', 'Currency', 'As of'),
    statements.flatMap((s) =>
      s.positions.map((p) => [
        ...[nameOf(s), text(p.name), text(p.symbol), figure(p.units), figure(p.price), figure(p.worth)],
        ...[text(p.currency), day(s.asOf)],
      ]),
    ),
  );
  if (sheets.size === 0) throw wrong('the file holds no payment, no balance and no holding');
  const leftOut = statements.reduce((n, s) => n + s.leftOut, 0);
  return {
    ...{ kind: 'ofx', dates: '1900', calc: 'auto', signed: false, today },
    entries: [...sheets.keys()].map((name) => ({ name, visibility: 'visible', part: null })),
    ...{ tables: [], keeps: new Set(), doubts: file.doubts },
    notes: [
      ...file.notes,
      'This is an export of a bank or a broker. It is read and never changed.',
      ...(leftOut === 0
        ? []
        : [`${plural(leftOut, 'entry', 'entries')} left out: they move no money or were taken back.`]),
    ],
    sheet: (name) =>
      Promise.resolve([...sheets].find(([own]) => own.toLowerCase() === name.toLowerCase())?.[1] ?? null),
  };
}
