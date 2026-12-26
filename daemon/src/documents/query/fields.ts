import { short } from '../answer.ts';
import type { Column } from '../columns.ts';
import { EMPTY, type Value, plain } from '../grid.ts';
import { wrong } from '../limits.ts';
import { placeText, refOf } from '../refs.ts';
import { type Table, indexOf, unknown } from '../tables.ts';
import type { ColumnInfo } from '../types.ts';
import { type Blanks, type Use, blanksOf } from './blanks.ts';
import { type Compared, PARTS, type Part } from './conditions.ts';
import type { Direction } from './direction.ts';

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
  /** It stands in the other table of the lookup. */
  isTaken: boolean;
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
  const known = function* (rows = f.table.rows): Generator<[at: number, v: Value]> {
    for (const at of rows) {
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
    texts: () => {
      const seen = new Map<string, string>();
      // A total can be asked for by its name.
      for (const [at, v] of known([...f.table.rows, ...f.table.totalRows]))
        if (v.kind === 'text' && !seen.has(v.text))
          seen.set(v.text, refOf(f.table.grid.rowNumber(at), f.column.column));
      return seen;
    },
    values: function* () {
      for (const [, v] of known([...f.table.rows, ...f.table.totalRows])) yield v;
    },
  };
}

/** The columns that a question may name: those of the table, then those taken from the other one. */
export class Fields {
  readonly table: Table;
  readonly #taken = new Map<string, { table: Table; index: number; label: string }>();
  readonly #blanks = new Map<Table, Record<Use, Map<number, Blanks | null>>>();
  /** Whether an empty cell says what the one above it says, where that can be. Null: where it is likely. */
  isFilled: boolean | null = null;
  /** Columns whose amounts are added with the sign that a letter beside them says, by their name in small letters. */
  signed: ReadonlyMap<string, Direction> = new Map();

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

  /** The empty cells of a field that can say what the cell above them says. */
  blanks(f: Field, use: Use): Blanks | null {
    let known = this.#blanks.get(f.table);
    if (known === undefined) this.#blanks.set(f.table, (known = { name: new Map(), size: new Map() }));
    const index = f.column.column - f.table.range.left;
    let own = known[use].get(index);
    if (own === undefined) known[use].set(index, (own = blanksOf(f.table, index, use, known.name)));
    return own;
  }
  /** A field as a name of its rows: in a condition, in a group or for the order. */
  asName(name: string, use: Use = 'name'): Field {
    const f = this.get(name);
    const blanks = this.blanks(f, use);
    if (blanks === null) return f;
    const isTaken = f.isTaken;
    return {
      ...f,
      value: (row) => {
        const at = isTaken ? row.other : row.at;
        const over = at === null ? undefined : blanks.cells.get(at);
        if (over === undefined || !(this.isFilled ?? blanks.isLikely)) return f.value(row);
        const v = f.column.value(over);
        return f.part === null ? v : partOf(f.part, v, f.column);
      },
    };
  }

  /** A field as an amount that is added or compared: with a minus where the letter beside it says that it went out. */
  asAmount(name: string): Field {
    const f = this.get(name);
    const d = this.signed.get(name.trim().toLowerCase());
    if (d === undefined) return f;
    return {
      ...f,
      value: (row) => {
        const v = f.value(row);
        return v.kind === 'number' && d.out.has(row.at) ? { ...v, text: `-${v.text}` } : v;
      },
    };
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
        isTaken: taken !== undefined,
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
