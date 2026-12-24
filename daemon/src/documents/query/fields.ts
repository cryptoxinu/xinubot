import type { Column } from '../columns.ts';
import { currencyOf } from '../formats.ts';
import { EMPTY, type Value } from '../grid.ts';
import { wrong } from '../limits.ts';
import { placeText, refOf } from '../refs.ts';
import { type Table, indexOf, unknown } from '../tables.ts';
import type { ColumnInfo } from '../types.ts';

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

const PARTS = ['year', 'quarter', 'month', 'day', 'unit'] as const;
type Part = (typeof PARTS)[number];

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

/** A column of words that says which currency the numbers beside it are in. */
export function currencyColumns(t: Table): { name: string; found: string[] }[] {
  return t.names.flatMap((name, i) => {
    const found = new Set<string>();
    // Nearly every column ends at its first cell here.
    for (const at of t.rows) {
      const v = t.grid.value(t.grid.findIn(at, t.range.left + i));
      if (v.kind === 'empty') continue;
      const currency = v.kind === 'text' ? currencyOf(v.text) : null;
      if (currency === null) return [];
      found.add(currency);
    }
    return found.size > 1 ? [{ name, found: [...found] }] : [];
  });
}
