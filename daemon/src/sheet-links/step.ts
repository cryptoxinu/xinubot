import type { ErrorCode, Json, Labels } from '@xinu/proto';
import type { WholeTable } from '../documents/query/whole.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { findRow, liveRows, revisionsOf, titleOf } from '../trackers/rows.ts';
import type { OthersWriter, SheetWriter } from '../trackers/sheet.ts';
import { Keys } from '../trackers/store.ts';
import {
  type Collection,
  type Evidence,
  type RowOf,
  type Values,
  type Written,
  isEmpty,
} from '../trackers/types.ts';
import { same } from '../trackers/values.ts';
import { type Entry, baseOf, putBase } from './base.ts';
import type { Counts, Link } from './link.ts';
import { beginAt } from './marks.ts';
import { clearSent, settleSent } from './sent.ts';
import { stillThere } from './still.ts';
import { type Line, type Odd, linesOf, nameOfKey } from './shape.ts';

/**
 * Rule 3 for one value: what the line held at the last step, what it holds now, and what stands in the tracker. `take`:
 * the value of the sheet is written. `replace`: it is, over one that was changed here as well. Undefined for `sheet`: the
 * cell cannot be read; for `base`: the line is new to this link.
 */
export function decide(o: {
  base: Json | undefined;
  sheet: Json | undefined;
  here: Json | undefined;
}): 'leave' | 'take' | 'replace' {
  const { base, sheet, here } = o;
  if (sheet === undefined || same(sheet, here)) return 'leave';
  // An empty cell that nobody has emptied says nothing about a value that is here.
  if (base === undefined) return isEmpty(sheet) ? 'leave' : isEmpty(here) ? 'take' : 'replace';
  if (same(sheet, base)) return 'leave';
  return same(here, base) ? 'take' : 'replace';
}

export interface Stepped extends Counts {
  columns: Record<string, string>;
  /** Rows whose line is gone, and that only the owner takes away. */
  refused: GoneRow[];
  /** Lines that the tracker does not take, each with why. */
  notTaken: { title: string; says: string }[];
  /** The rows that the sheet has a line for. */
  rows: ReadonlySet<string>;
}
export interface GoneRow {
  id: string;
  rev: number;
}
export interface StepOf {
  collection: Collection;
  link: Link;
  table: WholeTable;
  /** The digest of the file. */
  tag: string;
  labels: Labels;
  /** Others write in it as well, whom the owner has named. */
  isShared: boolean;
  change: string;
  now: number;
}

type StepWriter = SheetWriter | OthersWriter;
/** Brings the tracker in step with the sheet, or says why the sheet is another one now. Code alone decides. */
export function step(t: Tx, writer: StepWriter, w: StepOf): Stepped | Odd {
  const { collection: c, link } = w;
  const base = baseOf(t, link);
  const isFresh = link.next === 'fresh';
  const read = linesOf(t, c, w.table, { columns: link.columns, base, isFresh });
  if ('shape' in read) return read;
  // The version that was read as the list: its values are noted, and what was changed here since then stays. A list leaves
  // a protected field empty when the owner did not send the file along. Now they have said that the sheet decides.
  const isNoted = link.next === 'first' && w.tag === link.tag;
  // A link that begins, also once more, knows none of the lines.
  const still = base.size > 0 || isNoted || isFresh ? null : stillThere(t, c, read.lines);
  if (still !== null)
    return {
      shape: 'still_there',
      detail: `line ${still.line} of the sheet may still have what you deleted or put into your vault, under ${still.field.replaceAll('_', ' ')}`,
    };
  // What a stop has left open is our own word there, before anything is compared.
  const known = !isNoted && !isFresh && settleSent(t, link, read.lines) ? baseOf(t, link) : base;
  if (isNoted || isFresh) clearSent(t, link);
  const run = new Step(t, writer, { ...w, base: known });
  for (const line of read.lines) {
    if (isNoted) run.note(line);
    else run.line(line, isFresh);
  }
  if (!isNoted) run.gone();
  putBase(t, link, { was: known, now: run.next, change: w.change, at: w.now });
  // What is different in a line that is seen for the first time was never changed since, so it does not go out by itself.
  const isNew = (name: string): boolean => isNoted || isFresh || !known.has(name);
  beginAt(t, link, new Map([...run.next].flatMap(([name, { rev }]) => (isNew(name) ? [[name, rev]] : []))));
  return {
    ...{ ...run.counts, leftOut: run.counts.leftOut + read.leftOut, columns: read.columns },
    ...{ refused: run.refused, notTaken: run.notTaken },
    rows: new Set([...run.next.values()].flatMap((e) => e.recordId ?? [])),
  };
}

class Step {
  readonly next = new Map<string, Entry>();
  readonly counts: Counts = {
    ...{ added: 0, changed: 0, removed: 0, keptHere: 0, replacedHere: 0, leftOut: 0 },
  };
  readonly refused: GoneRow[] = [];
  readonly notTaken: { title: string; says: string }[] = [];
  readonly #t: Tx;
  readonly #writer: StepWriter;
  readonly #w: StepOf & { base: ReadonlyMap<string, Entry> };
  readonly #keys: Keys;
  readonly #byName = new Map<string, RowOf>();
  readonly #byId = new Map<string, RowOf>();

  constructor(t: Tx, writer: StepWriter, w: StepOf & { base: ReadonlyMap<string, Entry> }) {
    this.#t = t;
    this.#writer = writer;
    this.#w = w;
    this.#keys = new Keys(t, w.collection);
    for (const row of liveRows(t, w.collection)) {
      const name = nameOfKey(w.collection, row.data);
      if (!this.#byName.has(name)) this.#byName.set(name, row);
      this.#byId.set(row.id, row);
    }
  }

  /** The row of a line: by its name, or the one that it became before somebody gave that another name here. */
  #rowOf(line: Line, was: Entry | undefined): RowOf | null {
    const own = was?.recordId == null ? undefined : this.#byId.get(was.recordId);
    return this.#byName.get(line.name) ?? own ?? null;
  }
  /**
   * Whether nobody but this sheet has written in the row. Without a line of the last step to go by, what came in by a list
   * out of it or by a step before counts: only a step writes with neither a device nor a run, as the owner or, where others
   * write in the sheet too, as nobody they know.
   */
  #isOwn(row: RowOf, was: Entry | undefined): boolean {
    if (was !== undefined) return was.isOwn && was.recordId === row.id && was.rev === row.rev;
    const { fills } = this.#w.link;
    return revisionsOf(this.#t, row.id).every(
      (x) =>
        x.undoneBy === null &&
        (fills.includes(x.changeId) ||
          (['owner', 'untrusted'].includes(x.origin) && x.runId === null && x.deviceId === null)),
    );
  }

  note(line: Line): void {
    const row = this.#rowOf(line, undefined);
    const isOwn = row !== null && this.#isOwn(row, undefined);
    // What the list of others left empty waits for the owner since then.
    const take = row === null || this.#w.isShared ? {} : this.#neverSet(row, line.values);
    const made = Object.keys(take).length === 0 ? null : this.#write(line, rowWith(row, take));
    if (made?.change === 'changed') this.counts.changed++;
    this.next.set(line.name, {
      data: full(line.values),
      ...{ recordId: row?.id ?? null, rev: made?.rev ?? row?.rev ?? 0, isOwn },
    });
  }
  /** What the line has for fields that nobody has ever filled or emptied in the row. */
  #neverSet(row: RowOf, values: Values): Values {
    const set = new Set(
      revisionsOf(this.#t, row.id).flatMap((x) => Object.keys({ ...x.before, ...x.after })),
    );
    return Object.fromEntries(Object.entries(full(values)).filter(([f]) => !set.has(f)));
  }

  line(line: Line, isFresh: boolean): void {
    const was = this.#w.base.get(line.name);
    // Of a cell that cannot be read it stays known what it held.
    const known = { ...was?.data, ...line.values };
    const row = this.#rowOf(line, was);
    const put = (entry: Omit<Entry, 'data'>): void => {
      this.next.set(line.name, { data: full(known), ...entry });
    };
    if (row === null) {
      const isSame = Object.entries(line.values).every(([f, v]) => same(v, was?.data[f]));
      // It was taken away here, and its line is as it was: it comes back when that changes (rule 5).
      if (was !== undefined && isSame && !isFresh) return put(was);
      const made = this.#write(line, { key: line.key, values: full(line.values) });
      if (made === null) return this.#keep(line, was);
      this.counts.added++;
      return put({ recordId: made.id, rev: made.rev, isOwn: true });
    }
    const [take, isOwn]: [Values, boolean] = [{}, this.#isOwn(row, was)];
    const over: string[] = [];
    for (const [field, sheet] of Object.entries(line.values)) {
      // What the sheet alone has written is what it held.
      const before = isOwn ? (row.data[field] ?? null) : undefined;
      const base = was === undefined || isFresh ? before : (was.data[field] ?? null);
      const what = decide({ base, sheet, here: row.data[field] });
      if (what === 'leave') continue;
      take[field] = sheet;
      if (what === 'replace') over.push(field);
    }
    if (Object.keys(take).length === 0) return put({ recordId: row.id, rev: row.rev, isOwn });
    const made = this.#write(line, rowWith(row, take));
    if (made === null) return this.#keep(line, was);
    if (made.change === 'changed') this.counts.changed++;
    // Out of a sheet in which others write, what would replace a word of the owner waits for them.
    const data = made.change === 'changed' ? (findRow(this.#t, made.id)?.data ?? {}) : {};
    this.counts.replacedHere += over.filter((f) => same(data[f], take[f])).length;
    put({ recordId: made.id, rev: made.rev, isOwn });
  }

  /** The lines that are not there any more. A row that somebody else has written in stays (rule 5). */
  gone(): void {
    const taken = new Set([...this.next.values()].map((e) => e.recordId));
    for (const [name, was] of this.#w.base) {
      if (this.next.has(name) || was.recordId === null) continue;
      const row = findRow(this.#t, was.recordId);
      // Its line can have another name now and be a line of the sheet all the same.
      if (row === null || row.deletedAt !== null || taken.has(row.id)) continue;
      if (!this.#isOwn(row, was)) {
        this.counts.keptHere++;
        continue;
      }
      const { labels, change } = this.#w;
      try {
        this.#t.savepoint(() =>
          this.#writer.remove(this.#t, this.#w.collection, {
            ...{ recordId: row.id, labels, changeId: change, evidence: [this.#from(null)] },
          }),
        );
        this.counts.removed++;
      } catch (e) {
        if (!isRefusal(e)) throw e;
        // Only the owner takes such a row away. It stays, and all else of the step goes in.
        this.counts.keptHere++;
        this.refused.push({ id: row.id, rev: row.rev });
      }
    }
  }

  /** A line that no row can be made of changes nothing, and is looked at again with the next version. */
  #keep(line: Line, was: Entry | undefined): void {
    this.counts.leftOut++;
    if (was !== undefined) this.next.set(line.name, was);
  }
  #from(line: number | null): Evidence {
    const { tag, now } = this.#w;
    return {
      ...{ kind: 'file', ref: line === null ? tag : `${tag}:${line}`, digest: tag, observedAt: now },
    } as const;
  }
  #write({ line, key }: Line, w: { key: Values; values: Values; recordId?: string }): Written | null {
    const { collection: c, labels, change } = this.#w;
    const from = this.#from(line);
    const guarded = c.schema.protected.filter((f) => f in w.values || f in w.key);
    try {
      const all = {
        ...{ ...w, space: c.space, collection: c.slug, labels, changeId: change },
        evidence: [from, ...guarded.map((field) => ({ ...from, field }))],
      };
      return this.#writer.write(this.#t, all, this.#keys).record;
    } catch (e) {
      if (!isRefusal(e)) throw e;
      // A value that is none of its field is seen in the sheet. Of any other refusal the owner has to hear.
      if (e.code !== 'invalid_argument') this.notTaken.push({ title: titleOf(c, key), says: e.message });
      return null;
    }
  }
}

/** The tracker has said no to this one line, and nothing is wrong with the step. */
const REFUSALS: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  ...(['invalid_argument', 'policy_blocked', 'conflict', 'not_found', 'unsupported', 'too_large'] as const),
]);
const isRefusal = (e: unknown): e is XinuError => e instanceof XinuError && REFUSALS.has(e.code);

const rowWith = (row: RowOf | null, values: Values): { key: Values; values: Values; recordId?: string } => ({
  ...{ key: {}, values },
  ...(row === null ? {} : { recordId: row.id }),
});
/** Without what is empty. */
const full = (values: Values): Values =>
  Object.fromEntries(Object.entries(values).filter(([, v]) => !isEmpty(v)));
