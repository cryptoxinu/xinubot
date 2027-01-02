import type { Labels, MessageBlock } from '@xinu/proto';
import { SEPARATORS, type Separator, shapeOf } from '../documents/csv/read.ts';
import type { WholeCell, WholeTable } from '../documents/query/whole.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { keyFieldsOf } from './receipts.ts';
import { findRow } from './rows.ts';
import { refuse } from './schema.ts';
import { Keys, type RecordStore } from './store.ts';
import { type Ask, type Collection, type Evidence, type FieldDef, type Values, isEmpty } from './types.ts';
import { folded, fromCell } from './values.ts';

/** More is no list that somebody keeps by hand (rule 41). */
export const MOST_ROWS = 2_000;

export const squashed = (name: string): string => folded(name).replace(/[\s_-]+/g, '');
/** Rule 43: which column goes into which field. What the model says counts first, then the names. */
export function mapped(
  c: Collection,
  columns: readonly string[],
  given: Readonly<Record<string, string>>,
): { fields: (FieldDef | null)[]; unmapped: string[] } {
  const { fields, owner_only } = c.schema;
  const said = new Map(Object.entries(given).map(([column, field]) => [squashed(column), field]));
  for (const [column, field] of Object.entries(given)) {
    if (!columns.some((x) => squashed(x) === squashed(column)))
      refuse('columns', 'names a column that the table does not have');
    if (field !== '' && !fields.some((f) => f.name === field))
      refuse('columns', `goes to the fields ${fields.map((f) => f.name).join(', ')}, or to "" for none`);
    if (owner_only.includes(field))
      throw new XinuError('policy_blocked', `only the owner sets ${field}`, { reason: 'owner_only', field });
  }
  const taken = new Set([...said.values()].filter((f) => f !== ''));
  if (taken.size < [...said.values()].filter((f) => f !== '').length)
    refuse('columns', 'puts two columns into one field');
  const out = columns.map((column): FieldDef | null => {
    const name = said.get(squashed(column));
    if (name !== undefined) return fields.find((f) => f.name === name) ?? null;
    const own = fields.find(
      (f) =>
        !taken.has(f.name) &&
        !owner_only.includes(f.name) &&
        [f.name, ...(f.also ?? [])].some((n) => squashed(n) === squashed(column)),
    );
    if (own === undefined) return null;
    taken.add(own.name);
    return own;
  });
  return {
    fields: out,
    unmapped: columns.filter((x, i) => out[i] === null && said.get(squashed(x)) !== ''),
  };
}

/** One line of a list as the values of a row. */
export interface ListRow {
  line: number;
  key: Values;
  values: Values;
  /** Cells that hold no value of their field. */
  emptied: number;
}
export interface List {
  rows: ListRow[];
  /** Lines without a usable key, and the totals of the table. */
  leftOut: number;
}

export interface Filled {
  /** New rows. */
  written: number;
  changed: number;
  /** The same as they were. */
  unchanged: number;
  /** Of these, those where something newer stands. */
  older: number;
  /** Rows without a usable key, a key for the second time, and the totals of the table. */
  leftOut: number;
  /** Cells that hold no value of their field. */
  emptied: number;
  asks: Ask[];
  proposals: string[];
}

const isSure = (cell: WholeCell): boolean => cell.status === 'ok' || cell.status === 'cached';

/** What the cells of a table give to the fields that its columns go into. */
export function listOf(c: Collection, table: WholeTable, fields: readonly (FieldDef | null)[]): List {
  const keyFields = keyFieldsOf(c);
  if (!fields.some((f) => f !== null && keyFields.includes(f.name)))
    refuse('columns', `need one for ${keyFields.join(' or ')}, which tells the rows apart`);
  const out: List = { rows: [], leftOut: table.leftOut };
  for (const { line, cells } of table.rows) {
    const [key, values]: [Values, Values] = [{}, {}];
    let isUsable = true;
    let emptied = 0;
    fields.forEach((f, i) => {
      const cell = cells[i];
      if (f === null || cell === undefined) return;
      const v = isSure(cell) ? fromCell(f, cell) : undefined;
      const isKey = keyFields.includes(f.name);
      if (v === undefined && isKey) isUsable = false;
      else if (v === undefined) emptied++;
      // An empty cell gives nothing, so it clears nothing.
      else if (v !== null) (isKey ? key : values)[f.name] = v;
    });
    if (isUsable) out.rows.push({ line, key, values, emptied });
    else out.leftOut++;
  }
  return out;
}

/** Writes every row of a list as one change. No value here has passed through a model. */
export function fillRows(
  t: Tx,
  store: RecordStore,
  c: Collection,
  w: {
    list: List;
    /** The digest of the file. */
    tag: string;
    /** The owner gave the file with the message that asked for it. */
    given: boolean;
    labels: Labels;
    /** The message that asked for it. */
    asked: string | null;
    runId: string;
    changeId: string;
    now: number;
  },
): Filled {
  const keyFields = keyFieldsOf(c);
  const { protected: guarded } = c.schema;
  const keys = new Keys(t, c);
  const seen = new Set<string>();
  const out: Filled = {
    written: 0,
    changed: 0,
    unchanged: 0,
    older: 0,
    leftOut: w.list.leftOut,
    emptied: 0,
    asks: [],
    proposals: [],
  };
  for (const row of w.list.rows) {
    const { line, key } = row;
    const values = { ...row.values };
    let { emptied } = row;
    const name = keys.of(key);
    if (keyFields.every((k) => isEmpty(key[k])) || seen.has(name)) {
      out.leftOut++;
      continue;
    }
    seen.add(name);
    const isNew = keys.find(key) === null;
    if (isNew && !w.given)
      for (const f of guarded.filter((x) => !keyFields.includes(x) && x in values)) {
        // A file that came from outside fills no protected field (rule 42).
        delete values[f];
        emptied++;
      }
    const from: Evidence = { kind: 'file', ref: `${w.tag}:${line}`, digest: w.tag, observedAt: w.now };
    const evidence: Evidence[] = [
      from,
      ...(w.asked === null ? [] : [{ kind: 'owner', ref: w.asked, digest: '', observedAt: w.now } as const]),
      ...guarded.filter((f) => f in values || f in key).map((field) => ({ ...from, field })),
    ];
    try {
      const { record, older, proposals } = store.write(
        t,
        {
          ...{ space: c.space, collection: c.slug, key, values, evidence, runId: w.runId },
          ...{ origin: w.given ? 'imported' : 'untrusted', labels: w.labels, changeId: w.changeId },
        },
        { keys, asks: out.asks, given: w.given, isList: true },
      );
      out.proposals.push(...proposals);
      if (record.change === 'added') out.written++;
      else if (record.change === 'changed') out.changed++;
      else out.unchanged++;
      if (older === true) out.older++;
      out.emptied += emptied;
    } catch (e) {
      // One line that cannot be written stops none of the others. Whoever may not write at all is told so.
      if (!(e instanceof XinuError) || e.code !== 'invalid_argument') throw e;
      out.leftOut++;
    }
  }
  return out;
}

// Use the same keys and the same exception for the owner's own rows before policy and in the write.
export function rowsToDrop(r: Reader, c: Collection, gone: readonly Values[]): string[] {
  if (gone.length === 0) return [];
  const keys = new Keys(r, c);
  return gone.flatMap((key) => {
    const id = keys.find(key);
    return id === null || findRow(r, id)?.data['source'] === 'owner' ? [] : [id];
  });
}

/** Takes away the rows that a list does not have any more. One that the owner wrote in stays. Gives how many went. */
export function dropRows(
  t: Tx,
  store: RecordStore,
  c: Collection,
  w: { ids: readonly string[]; tag: string; labels: Labels; runId: string; changeId: string; now: number },
): number {
  for (const recordId of w.ids) {
    store.remove(t, c, {
      ...{ recordId, origin: 'imported', labels: w.labels, runId: w.runId, changeId: w.changeId },
      evidence: [{ kind: 'file', ref: w.tag, digest: w.tag, observedAt: w.now }],
    });
  }
  return w.ids.length;
}

/** The longest text that the owner pasted into one of these messages: the list that they mean. */
export function pastedIn(messages: readonly { blocks: readonly MessageBlock[] }[]): string | null {
  const all = messages.flatMap(({ blocks }) =>
    blocks.flatMap((b) => {
      if (b.type !== 'text') return [];
      if (b.inputKind === 'pasted') return [b.text];
      return (b.ranges ?? []).filter((x) => x.kind === 'pasted').map((x) => b.text.slice(x.start, x.end));
    }),
  );
  const [longest] = all.sort((a, b) => b.length - a.length);
  return longest === undefined || longest.trim() === '' ? null : longest;
}
/** The mark between the fields of pasted lines. A list of one column has none. */
export function separatorOf(bytes: Buffer): Separator {
  const { mark } = shapeOf(bytes);
  return (Object.keys(SEPARATORS) as Separator[]).find((k) => SEPARATORS[k] === mark) ?? ',';
}
