import { short } from '../answer.ts';
import type { Column } from '../columns.ts';
import { currencyOf } from '../formats.ts';
import { EMPTY, type Value, plain } from '../grid.ts';
import { wrong } from '../limits.ts';
import { placeText, refOf } from '../refs.ts';
import { type Table, indexOf, unknown } from '../tables.ts';
import type { ColumnInfo } from '../types.ts';
import { type Compared, PARTS, type Part } from './conditions.ts';

/** One row of the question: a row of the table, and the row of the other one that belongs to it. */
export interface Row {
  at: number;
  other: number | null;
}

/** A column, or a part of one: `Date.month`, `Amount.unit`. */
export interface Field {
  label: string;
  info: ColumnInfo;
  column: Column;
  table: Table;
  /** Null for the column itself. */
  part: Part | null;
  /** The cell behind it, -1 for none. */
  cell(row: Row): number;
  value(row: Row): Value;
  ref(row: Row): string;
}

function partOf(part: Part, v: Value, c: Column): Value {
  if (v.kind === 'empty' || v.kind === 'bad') return v;
  const { status } = v;
  if (part === 'unit') {
    const unit = c.unitOf(v);
    return v.kind !== 'number' || unit === '' ? { ...EMPTY, status } : { kind: 'text', text: unit, status };
  }
  // What is no day in a column of days is listed as such, not put into a group of nothing.
  if (v.kind !== 'date' && v.kind !== 'datetime') return { kind: 'bad', text: '', status };
  const [year, month] = [v.text.slice(0, 4), v.text.slice(5, 7)];
  switch (part) {
    case 'year':
      return { kind: 'number', text: String(Number(year)), status };
    case 'quarter':
      return { kind: 'text', text: `${year}-Q${Math.ceil(Number(month) / 3)}`, status };
    case 'month':
      return { kind: 'text', text: `${year}-${month}`, status };
    case 'day':
      return { kind: 'date', text: v.text.slice(0, 10), status };
  }
}

const TYPES: Record<Part, ColumnInfo['type']> = {
  ...{ year: 'number', quarter: 'text', month: 'text', day: 'date', unit: 'text' },
};

/** What a condition has to know of a field. */
export function comparedOf(f: Field): Compared {
  const known = function* (): Generator<[at: number, v: Value]> {
    for (const at of f.table.rows) {
      const cell = f.table.grid.findIn(at, f.column.column);
      const v = f.column.value(cell);
      if (v.kind !== 'empty' && v.kind !== 'bad')
        yield [at, f.part === null ? v : partOf(f.part, v, f.column)];
    }
  };
  const isOwn = (v: Value): boolean =>
    f.info.type === 'mixed' || f.info.type === (v.percent === true ? 'percent' : v.kind);
  return {
    ...{ label: f.label, info: f.info, part: f.part, units: f.column.units },
    example: () => {
      for (const [at, v] of known()) {
        const said = plain(v);
        if (!isOwn(v) || said === null) continue;
        const text = typeof said === 'object' ? Object.values(said).join('') : String(said);
        const ref = refOf(f.table.grid.rowNumber(at), f.column.column);
        return `${ref} ${f.part === null ? '' : `gives .${f.part} `}${f.part === null ? 'is' : 'as'} ${typeof said === 'string' ? JSON.stringify(short(text, 60)) : text}`;
      }
      return '';
    },
    every: (is) => {
      for (const [, v] of known()) if (!is(v)) return false;
      return true;
    },
  };
}

/** The columns that a question may name: those of the table, then those taken from the other one. */
export class Fields {
  readonly table: Table;
  readonly #taken = new Map<string, { table: Table; index: number; label: string }>();

  constructor(table: Table) {
    this.table = table;
  }

  /** Adds a column of the other table. One whose name is there already gets a number. */
  take(other: Table, name: string): string {
    const index = indexOf(other, name);
    if (index < 0) throw unknown(other, name);
    const base = other.names[index] ?? name;
    let label = base;
    for (let n = 2; indexOf(this.table, label) >= 0 || this.#taken.has(label.toLowerCase()); n++)
      label = `${base} (${n})`;
    this.#taken.set(label.toLowerCase(), { table: other, index, label });
    return label;
  }
  get taken(): string[] {
    return [...this.#taken.values()].map((t) => t.label);
  }

  /** Null for a name that nothing has. */
  #whole(name: string): Field | null {
    const taken = this.#taken.get(name.trim().toLowerCase());
    const table = taken?.table ?? this.table;
    const index = taken?.index ?? indexOf(table, name);
    if (index < 0) return null;
    const column = table.column(index);
    const { grid } = table;
    const cell = (row: Row): number => {
      const at = taken === undefined ? row.at : row.other;
      return at === null ? -1 : grid.findIn(at, column.column);
    };
    return {
      ...{
        label: taken === undefined ? (table.names[index] ?? name) : taken.label,
        info: column.info,
        column,
        table,
        part: null,
        cell,
      },
      value: (row) => column.value(cell(row)),
      ref: (row) => {
        const at = taken === undefined ? row.at : row.other;
        const ref = at === null ? '' : refOf(grid.rowNumber(at), column.column);
        return taken === undefined ? ref : placeText(grid.name, ref);
      },
    };
  }

  has(name: string): boolean {
    return this.#whole(name.trim().replace(/\.\w+$/, '')) !== null || this.#whole(name) !== null;
  }
  get(name: string): Field {
    const whole = this.#whole(name);
    if (whole !== null) return whole;
    const m = /^(.+)\.(\w+)$/.exec(name.trim());
    const part = PARTS.find((p) => p === m?.[2]?.toLowerCase());
    const base = part === undefined ? null : this.#whole(m?.[1] ?? '');
    if (base === null || part === undefined) throw unknown(this.table, name);
    if (part !== 'unit' && !['date', 'datetime', 'mixed'].includes(base.info.type))
      throw wrong(
        `"${base.label}" holds no days (${base.info.type}${base.info.note === undefined ? '' : `, ${base.info.note}`}), so it has no .${part}`,
      );
    return {
      ...{ ...base, part, label: `${base.label}.${part}` },
      info: {
        name: `${base.label}.${part}`,
        letter: base.info.letter,
        share: 1,
        formula: base.info.formula,
        type: TYPES[part],
      },
      value: (row) => partOf(part, base.value(row), base.column),
    };
  }
}

const NAMED_CURRENCY = /curr|währ|waehr|devise|moneda|valuta|moeda/i;
/** A column of words that says which currency the numbers beside it are in, though a cell may say `n/a`. */
export function currencyColumns(t: Table): { name: string; found: string[] }[] {
  return t.names.flatMap((name, i) => {
    const found = new Map<string, number>();
    let [money, all] = [0, 0];
    for (const at of t.rows) {
      const text = t.grid.textOf(t.grid.findIn(at, t.range.left + i))?.trim() ?? '';
      if (text === '') continue;
      all++;
      const currency = text.length > 4 ? null : currencyOf(text);
      if (currency === null) continue;
      money++;
      found.set(currency, (found.get(currency) ?? 0) + 1);
    }
    // One code among a hundred words is a word.
    return found.size > 1 && (money * 10 >= all || NAMED_CURRENCY.test(name))
      ? [{ name, found: [...found.keys()] }]
      : [];
  });
}
