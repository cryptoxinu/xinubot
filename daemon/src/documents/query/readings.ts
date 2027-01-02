import { numberIn } from '../answer.ts';
import { DocFault } from '../limits.ts';
import { type Table, type Unsure, rowsText, unsureText } from '../tables.ts';
import { listed, plural } from '../telling.ts';
import type { CellValue, SheetQuery } from '../types.ts';
import type { Use } from './blanks.ts';
import type { Choice } from './choice.ts';
import { type Test, type Verdict, testOf } from './conditions.ts';
import type { Direction } from './direction.ts';
import { type Field, type Fields, type Row, comparedOf } from './fields.ts';
import type { Join } from './join.ts';
import { type Output, grouped, listing, useOf } from './shapes.ts';
import { Skipped } from './skipped.ts';

/** One way to read the table, worked out. */
export interface Worked {
  /** The rows that meet all conditions, with their partners. */
  kept: Row[];
  /** Rows that meet those of the table itself and have no partner. */
  alone: Row[];
  out: Output;
  skipped: Skipped;
}
/** What another reading of the table would say. */
export interface Others {
  totals: string[];
  rows: string[];
  names: string[];
  notes: string[];
  /** The rows of which a doubt speaks. */
  told: Set<number>;
}

interface Tested {
  field: Field;
  test: Test;
}
const toRow = (at: number): Row => ({ at, other: null });

export class Reader {
  readonly #q: SheetQuery;
  readonly #fields: Fields;
  readonly #join: Join | null;
  readonly #tests: Tested[];

  constructor(q: SheetQuery, fields: Fields, join: Join | null) {
    [this.#q, this.#fields, this.#join] = [q, fields, join];
    this.#tests = (q.where ?? []).map((c) => {
      const isBare = c.op === 'empty' || c.op === 'not_empty';
      const field = isBare ? fields.get(c.field) : fields.asName(c.field, useOf(q, c.field, c.op));
      return { field, test: testOf(c.op, c.value, comparedOf(field)) };
    });
  }

  /** Those of these rows that meet the conditions. */
  meeting(rows: readonly number[]): number[] {
    return rows.length === 0 ? [] : [...new Set(this.#kept(rows, new Skipped()).kept.map((r) => r.at))];
  }
  read(rows: readonly number[]): Worked {
    const skipped = new Skipped();
    const { kept, alone } = this.#kept(rows, skipped);
    return { kept, alone, skipped, out: this.#shape(kept, skipped) };
  }
  #shape(rows: readonly Row[], skipped: Skipped): Output {
    const isGrouped = this.#q.measures !== undefined || this.#q.groupBy !== undefined;
    return (isGrouped ? grouped : listing)(this.#q, this.#fields, rows, skipped);
  }

  /** Keeps the rows that meet all conditions. A row that nobody can judge is left out and its cell is listed. */
  #kept(places: readonly number[], skipped: Skipped): { kept: Row[]; alone: Row[] } {
    const of = (isTaken: boolean): Tested[] => this.#tests.filter(({ field }) => field.isTaken === isTaken);
    const own = filtered(places.map(toRow), of(false), skipped);
    if (this.#join === null) return { kept: own, alone: [] };
    const pairs = this.#join.apply(own, skipped);
    const alone = pairs.filter((r) => r.other === null);
    // A key that nobody can read may be that of a row without a partner.
    if (alone.length > 0) for (const b of this.#join.bad) skipped.add(b.ref, b.why);
    return { kept: filtered(pairs, of(true), skipped), alone };
  }

  /** Works the answer out in each other way in which the table can be read, and tells those that differ. */
  others(main: Worked, choice: Choice): Others {
    const [q, fields] = [this.#q, this.#fields];
    const t = fields.table;
    const o: Others = { totals: [], rows: [], names: [], notes: [], told: new Set() };
    const base = new Set(choice.rows);
    for (const u of choice.open.flatMap((u) => apart(t, u))) {
      const rows = u.rows.filter((at) => u.isOut !== base.has(at));
      if (this.meeting(rows).length === 0) continue;
      const own = new Set(rows);
      const flipped = u.isOut
        ? [...choice.rows, ...rows].sort((a, b) => a - b)
        : choice.rows.filter((at) => !own.has(at));
      const said = this.#difference(main.out, () => this.read(flipped).out);
      if (said === null) continue;
      (u.kind === 'total' ? o.totals : o.rows).push(lineOf(t, { ...u, rows }, said, q.totals));
      for (const at of rows) o.told.add(at);
    }
    const names: [name: string, use: Use][] = [
      ...(q.where ?? []).map((c): [string, Use] => [c.field, useOf(q, c.field, c.op)]),
      ...(q.groupBy ?? []).map((n): [string, Use] => [n, useOf(q, n)]),
      ...this.#sorted().map((n): [string, Use] => [n, 'size']),
      ...this.#keys().map((n): [string, Use] => [n, 'name']),
    ];
    const blanks = names.flatMap(([n, use]) => {
      const f = fields.get(n);
      const b = fields.blanks(f, use);
      return b === null ? [] : [{ f, b }];
    });
    for (const isFilled of [false, true]) {
      const other = blanks.filter(({ b }) => b.isLikely !== isFilled);
      if (other.length === 0) continue;
      fields.isFilled = isFilled;
      const said = this.#difference(main.out, () => this.read(choice.rows).out);
      fields.isFilled = null;
      if (said === null) continue;
      const count = other.reduce((n, { b }) => n + b.cells.size, 0);
      const of = listed([...new Set(other.map(({ f }) => `"${f.label}"`))]);
      o.names.push(
        isFilled
          ? `${plural(count, 'empty cell')} of ${of} may mean the name above ${count === 1 ? 'it' : 'them'}, and counted as empty. Read as that name, ${said}.`
          : `${plural(count, 'empty cell')} of ${of} ${count === 1 ? 'was' : 'were'} read as the name above ${count === 1 ? 'it' : 'them'}${other.some(({ b }) => b.isMerged) ? ', whose merged cell covers them' : ''}. Read as empty, ${said}.`,
      );
    }
    this.#sayPairs(main, o);
    this.#sayAsked(main, choice, o);
    return o;
  }

  /** What the answer would be without some of its rows, null when it is the same. */
  without(main: Worked, rows: readonly number[], some: readonly number[]): string | null {
    const own = new Set(some);
    return this.#difference(main.out, () => this.read(rows.filter((at) => !own.has(at))).out);
  }

  /** What the answer would be with the signs that letters beside the amounts say, null when it is the same. */
  withSigns(main: Worked, rows: readonly number[], signs: ReadonlyMap<string, Direction>): string | null {
    const before = this.#fields.signed;
    this.#fields.signed = new Map([...before, ...signs]);
    try {
      return this.#difference(main.out, () => this.read(rows).out);
    } finally {
      this.#fields.signed = before;
    }
  }

  /** Several totals that were asked for: one can hold the others. */
  #sayAsked(main: Worked, { isAsked }: Choice, o: Others): void {
    const isSum = (this.#q.measures ?? []).some((m) => m.fn === 'sum' || m.fn === 'avg');
    if (!isSum || isAsked.length < 2) return;
    // Two in one figure: one for each year stands alone in its group.
    const asked = new Set(isAsked);
    const together = main.out.groups
      .map((g) => [...new Set(g.map((r) => r.at).filter((at) => asked.has(at)))])
      .filter((own) => own.length > 1)
      .flat();
    if (together.length > 0)
      o.totals.push(
        `${plural(together.length, 'total')} were put together, and one of them can hold the others: ${rowsText(this.#fields.table, together)}.`,
      );
  }
  /** Rows that stand in the answer once for each partner. */
  #sayPairs(main: Worked, o: Others): void {
    if (this.#join === null) return;
    const seen = new Set<number>();
    const once = main.kept.filter((r) => !seen.has(r.at) && seen.add(r.at).size > 0);
    if (once.length === main.kept.length) return;
    const line = `${plural(once.length, 'row')} became ${main.kept.length}, because some have more than one partner`;
    if (this.#q.measures === undefined) {
      o.notes.push(`${line}.`);
      return;
    }
    const said = this.#difference(main.out, () => this.#shape(once, new Skipped()));
    if (said === null) o.notes.push(`${line}.`);
    else o.rows.push(`${line} and count once for each. Counted once, ${said}.`);
  }
  #sorted(): string[] {
    return this.#q.measures === undefined && this.#q.groupBy === undefined
      ? (this.#q.sort ?? []).map((s) => s.field)
      : [];
  }
  #keys(): string[] {
    return this.#q.lookup === undefined ? [] : [this.#q.lookup.on[0]];
  }

  /** Null when both ways give one answer, else what the other one says. */
  #difference(main: Output, work: () => Output): string | null {
    let other: Output;
    try {
      other = work();
    } catch (e) {
      if (e instanceof DocFault) return 'there is no one answer';
      throw e;
    }
    const q = this.#q;
    const isList = q.measures === undefined && q.groupBy === undefined;
    // An answer names the number of all its rows, also where it shows only some.
    const isLonger = isList && main.rows.length !== other.rows.length;
    const from = numberIn(q.after, (q.after ?? '').split(':')[0] ?? '', 'r');
    const part = (rows: readonly CellValue[][]): string[] =>
      (q.limit === undefined ? rows : rows.slice(from, from + q.limit)).map((r) => JSON.stringify(r));
    const [a, b] = [part(main.rows), part(other.rows)];
    if (q.sort === undefined && q.measures !== undefined && q.limit === undefined) {
      a.sort();
      b.sort();
    }
    if (!isLonger && a.length === b.length && a.every((x, i) => x === b[i])) return null;
    return q.measures === undefined
      ? `there are ${plural(other.rows.length, 'row')}`
      : figuresIn(q, main, other);
  }
}

const textOf = (v: CellValue): string =>
  v === null ? 'nothing' : typeof v === 'object' ? Object.values(v).join('') : String(v);
/** The figures of the other reading, those that differ. */
function figuresIn(q: SheetQuery, main: Output, other: Output): string {
  const keys = q.groupBy?.length ?? 0;
  const known = new Map(main.rows.map((r) => [JSON.stringify(r.slice(0, keys)), r]));
  const said = other.rows.flatMap((r) => {
    const own = known.get(JSON.stringify(r.slice(0, keys)));
    known.delete(JSON.stringify(r.slice(0, keys)));
    const figures = r.flatMap((v, i) =>
      i >= keys && JSON.stringify(v) !== JSON.stringify(own?.[i])
        ? [`"${other.columns[i]}" is ${textOf(v)}`]
        : [],
    );
    const of = r.slice(0, keys).map(textOf).join(', ');
    return figures.length === 0 ? [] : [`${figures.join(' and ')}${keys === 0 ? '' : ` for ${of}`}`];
  });
  const gone = [...known.values()].map((r) => `there is no ${r.slice(0, keys).map(textOf).join(', ')}`);
  return listed([...said, ...gone], 3);
}

/** A row that is called a total, or nothing, is told apart from those that only fit: often one alone is a sum. */
function apart(t: Table, u: Unsure): Unsure[] {
  if (u.kind !== 'total') return [u];
  const [said, others] = [u.rows.filter((at) => t.isSaid(at)), u.rows.filter((at) => !t.isSaid(at))];
  return said.length === 0 || others.length === 0 ? [u] : [said, others].map((rows) => ({ ...u, rows }));
}

/** One sentence on rows that can be meant otherwise: what was done, what else comes out, and how to settle it. */
function lineOf(t: Table, u: Unsure, said: string, totals: SheetQuery['totals']): string {
  const isOne = u.rows.length === 1;
  const other = `${unsureText(t, u)} ${u.isOut ? 'With' : 'Without'} ${isOne ? 'it' : 'them'}, ${said}.`;
  switch (u.kind) {
    case 'total':
      if (totals === 'leave_out')
        return `${other} Only ${isOne ? 'its numbers say' : 'their numbers say'} so. A condition on ${isOne ? 'its name' : 'their names'} settles it.`;
      return u.isOut
        ? `${other} Say totals: "leave_out" if that is right, or "keep" to count every total.`
        : `${other} Say totals: "leave_out" if ${isOne ? 'it is one' : 'they are'}.`;
    case 'below':
      return `${other} Give {sheet, range, headerRows} to read one part.`;
    case 'units':
    case 'names':
    case 'remark':
    case 'heading':
    case 'line':
    case 'balance':
      return `${other} Give {sheet, range, headerRows} for the rows you mean.`;
  }
}

function filtered(rows: Row[], tests: readonly Tested[], skipped: Skipped): Row[] {
  if (tests.length === 0) return rows;
  return rows.filter((row) => {
    const verdicts: Verdict[] = tests.map(({ field, test }) => test(field.value(row)));
    // One condition that surely fails settles it, whatever the others are.
    if (verdicts.includes(false)) return false;
    verdicts.forEach((v, i) => typeof v === 'string' && skipped.add(tests[i]?.field.ref(row) ?? '', v));
    return verdicts.every((v) => v === true);
  });
}
