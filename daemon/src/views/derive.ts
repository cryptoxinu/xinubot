import type {
  Block,
  Column,
  JsonObject,
  Operand,
  Rule,
  Scalar,
  TableBlock,
  Value,
  View,
  Worked,
} from '@xinu/proto';
import {
  type Moment,
  amountOf,
  canonical,
  clockOf,
  dayIn,
  dayText,
  holds,
  instant,
  isOtherMoney,
  isTooLarge,
  isUnclear,
  isUnread,
  momentOf,
  moneyIn,
  sayAmount,
  sayNumber,
  saySpan,
  tidy,
} from './numbers.ts';
import { arranged } from './arrange.ts';
import { aspect } from './local.ts';
import { cellIn, isOfTwo, ofTwo, standsOn } from './operands.ts';
import { placesIn } from './order.ts';
import {
  type Row,
  type State,
  countedRows,
  compare,
  dayOf,
  isEmpty,
  isWorked,
  hasEnds,
  isOpen,
  judged,
  Lacks,
  matches,
  refName,
  stateOf,
  textOf,
  omit,
  partsOf,
  ruledRows,
  unfiltered,
} from './rows.ts';

/** What the numbers of a view are worked out from by code (R-405). `Rules/Derive.swift` in XinuKit does the same. */
export type DeriveFault =
  | 'no_such_rows'
  | 'no_such_field'
  | 'no_such_value'
  | 'no_numbers'
  | 'unclear_number'
  | 'too_large'
  | 'mixed_units'
  | 'mixed_zones'
  | 'no_dates'
  | 'going_round';

export interface Result {
  result?: Scalar;
  total?: number;
  missing?: number;
  unit?: string;
}
export type Outcome = Result | { fault: DeriveFault };
export const failed = (o: Outcome): o is { fault: DeriveFault } => 'fault' in o;

interface Given {
  row: Row;
  v: Row[string] | undefined;
}

const DATED = ['at', 'day', 'date', 'x'];

/** Where each row stands in time: by the fields that say when, else by its labels, where all that have an order agree. */
function placesOf(rows: Row[]): number[] | null {
  const own = rows.map((row) => DATED.map((k) => dayIn(row[k])).find((m) => m !== null) ?? null);
  if (own.every((m) => m !== null)) return own.map(instant);
  const labels = (k: string): number[] | null => {
    const texts = rows.map((row) => (NAMES_YEAR.test(k) || typeof row[k] === 'string' ? textOf(row[k]) : ''));
    return texts.includes('') ? null : placesIn(texts);
  };
  // A plan or an axis.
  for (const k of ['at', 'x']) if (rows.every((row) => k in row)) return labels(k);
  const found = Object.keys(rows[0] ?? {}).flatMap((k) => (k === 'id' ? [] : [labels(k)]));
  const [one = null, ...others] = found.filter((p) => p !== null);
  return others.every((o) => String(o) === String(one)) ? one : null;
}
const NAMES_YEAR = /^(year|jahr|season|saison)/i;

/** Oldest first, or null where code cannot tell which of them came first. */
export function inTime(rows: Row[]): Row[] | null {
  return (
    placesOf(rows)
      ?.map((at, i) => ({ row: rows[i] ?? {}, i, at }))
      .sort((a, b) => a.at - b.at || a.i - b.i)
      .map((d) => d.row) ?? null
  );
}

/** What a block says of the unit of a field, for a cell that is a bare number. */
export function unitOf(b: Block | undefined, field: string | undefined): string {
  if (b?.type === 'table') {
    const column = b.columns.find((c) => c.key === field);
    return column?.unit ?? (column?.kind === 'percent' || column?.kind === 'share' ? '%' : '');
  }
  if (b?.type === 'list') return field === 'end' ? (b.unit ?? '') : '';
  if (b?.type === 'chart') return b.series.find((s) => s.name === field)?.unit ?? b.unit ?? '';
  return '';
}

function amounts(
  given: Given[],
  unit: string,
): { list: number[]; unit: string; missing: number } | { fault: DeriveFault } {
  if (given.some((g) => isUnclear(g.v))) return { fault: 'unclear_number' };
  if (given.some((g) => isTooLarge(g.v))) return { fault: 'too_large' };
  const read = given.map((g) => amountOf(g.v));
  const found = read.filter((a) => a !== null);
  if (found.length === 0 && given.some((g) => !isEmpty(g.v))) return { fault: 'no_numbers' };
  // A short sum would stand beside a row that shows its amount.
  if (found.length > 0 && given.some((g) => isUnread(g.v))) return { fault: 'unclear_number' };
  const units = found.map((a) => (a.unit === '' ? unit : a.unit)).filter((u) => u !== '');
  if (new Set(units.map(canonical)).size > 1) return { fault: 'mixed_units' };
  return { list: found.map((a) => a.n), unit: units[0] ?? '', missing: given.length - found.length };
}

const total = (list: number[]): number => tidy(list.reduce((a, b) => a + b, 0));
const lacking = (missing: number): { missing?: number } => (missing === 0 ? {} : { missing });
const inUnit = (unit: string): { unit?: string } => (unit === '' ? {} : { unit });

/**
 * The unit that a figure is told in: the one that was given, if there is one. But the host has taken it from the rows
 * that stood there then, and a finger may have chosen others since: a currency that is not theirs is not kept. An amount
 * that names its own, "25 USD", has none beside it.
 */
export function toldIn(given: string | undefined, { result, unit = '' }: Result): { unit?: string } {
  const own = typeof result === 'string' ? (amountOf(result)?.unit ?? '') : '';
  const isNamed = moneyIn(own) !== '' && moneyIn(given ?? '') !== '';
  return given === undefined || isNamed || isOtherMoney(given, unit) ? inUnit(unit) : { unit: given };
}

/**
 * One rule over rows. `state` is what stands in the controls, `block` the one that the rows are of. A row that a filter
 * cannot judge is not in the number, and is counted as one that the number lacks.
 */
export function workOut(w: Worked, rows: Row[], state: State = {}, block?: Block): Outcome {
  const { rule, where } = w;
  if (rule === undefined) return {};
  const lacks = new Lacks(block);
  const got = reckon(w, rows, { state, block, lacks });
  if (!hasEnds(where) || failed(got)) return got;
  const open = rows.filter((r) => isOpen(lacks.judge(r), where, state));
  const field = w.of?.field ?? 'end';
  // The whole of a share has every row in it, and has counted those that lack its own field.
  const more =
    rule === 'share' ? open.filter((r) => amountOf(r[field]) !== null && !lacks.of(r).isPart(field)) : open;
  return { ...got, ...lacking((got.missing ?? 0) + more.length) };
}

interface Around {
  state: State;
  block: Block | undefined;
  lacks: Lacks;
}

function reckon(w: Worked, rows: Row[], around: Around): Outcome {
  const { rule, where } = w;
  const { state, block, lacks } = around;
  const { judge } = lacks;
  const stand = where === undefined ? rows : rows.filter((r) => matches(judge(r), where, state));
  const kept = stand.map(judge);
  const field = w.of?.field;
  if (field !== undefined && rows.length > 0 && !rows.some((r) => field in r))
    return { fault: 'no_such_field' };
  if (rule === 'count') {
    return { result: field === undefined ? kept.length : kept.filter((r) => !isEmpty(r[field])).length };
  }
  if (rule === 'progress') return progress(kept, field, w);
  if (rule === 'booked' || rule === 'free_from' || rule === 'nights' || rule === 'days')
    return time(rule, kept);
  if (field === undefined) {
    // What stands at the end of its rows is what a list adds up.
    const of = { ...w.of, field: 'end' };
    return rows.some((r) => 'end' in r) ? reckon({ ...w, of }, rows, around) : { fault: 'no_such_field' };
  }
  const given = (list: Row[]): Given[] => list.map((row) => ({ row, v: row[field] }));
  const own = unitOf(block, field);
  const ordered = (list: Row[]): Row[] | null => inTime(list) ?? (list.length < 2 ? list : null);
  if (rule === 'min' || rule === 'max' || rule === 'last')
    return choose(rule, given(kept), { show: w.show, unit: own, ordered });
  const inOrder = rule === 'change' ? ordered(kept) : kept;
  if (inOrder === null) return { fault: 'no_dates' };
  // A sum counts what is known of a row, and the row as one that is not known whole.
  const isAdded = rule === 'sum' || rule === 'share';
  const parts = (of: Row[]): number => of.filter((r) => lacks.of(r).isPart(field)).length;
  const got = amounts(given(isAdded ? stand : inOrder), own);
  if ('fault' in got) return got;
  const { list, unit } = got;
  const missing = got.missing + (isAdded ? parts(stand) : 0);
  if (rule === 'sum') {
    if (list.length === 0 && missing > 0) return lacking(missing);
    return { result: total(list), ...inUnit(unit), ...lacking(missing) };
  }
  if (rule === 'mean') {
    if (list.length === 0) return lacking(missing);
    return { result: tidy(total(list) / list.length), ...inUnit(unit), ...lacking(missing) };
  }
  if (rule === 'share') {
    const all = amounts(given(rows), own);
    if ('fault' in all) return all;
    const whole = total(all.list);
    const lacks = lacking(all.missing + parts(rows));
    if (whole === 0) return lacks;
    return { result: tidy((total(list) / whole) * 100), unit: '%', ...lacks };
  }
  const [first, last] = [list[0], list.at(-1)];
  if (first === undefined || last === undefined || list.length < 2) return lacking(missing);
  if (w.as !== 'percent') return { result: tidy(last - first), ...inUnit(unit), ...lacking(missing) };
  if (first === 0) return lacking(missing);
  return { result: tidy(((last - first) / Math.abs(first)) * 100), unit: '%', ...lacking(missing) };
}

function progress(rows: Row[], field: string | undefined, w: Worked): Outcome {
  const done = rows.filter((r) =>
    field === undefined ? r['done'] === true || r['state'] === 'done' : r[field] === true,
  );
  const all = rows.length;
  if (w.as !== 'percent') return { result: done.length, total: all };
  return all === 0 ? {} : { result: tidy((done.length / all) * 100), unit: '%' };
}

function choose(
  rule: 'min' | 'max' | 'last',
  given: Given[],
  o: { show: string | undefined; unit: string; ordered: (rows: Row[]) => Row[] | null },
): Outcome {
  const there = given.filter((g) => !isEmpty(g.v));
  const missing = lacking(given.length - there.length);
  const say = (g: Given): Outcome => {
    const v = o.show === undefined ? g.v : g.row[o.show];
    if (v === undefined || v === null || typeof v === 'object') return { fault: 'no_such_field' };
    const unit = o.show === undefined && typeof v === 'number' ? o.unit : '';
    return { result: v, ...inUnit(unit), ...missing };
  };
  if (rule === 'last') {
    const rows = o.ordered(there.map((g) => g.row));
    if (rows === null) return { fault: 'no_dates' };
    const last = there.find((g) => g.row === rows.at(-1));
    return last === undefined ? missing : say(last);
  }
  const units = amounts(there, o.unit);
  if ('fault' in units && units.fault !== 'no_numbers') return units;
  let best: Given | undefined;
  for (const g of there) {
    const order = best === undefined ? 1 : compare(g.v, best.v);
    if (order === null) return { fault: 'no_numbers' };
    if (best === undefined || (rule === 'max' ? order > 0 : order < 0)) best = g;
  }
  return best === undefined ? missing : say(best);
}

function time(rule: 'booked' | 'free_from' | 'nights' | 'days', rows: Row[]): Outcome {
  const moments = rows.map((row) => {
    const start =
      momentOf(row['at']) ?? momentOf(row['from']) ?? momentOf(row['day']) ?? momentOf(row['date']);
    return { row, start, end: momentOf(row['until']) ?? momentOf(row['to']) };
  });
  const seen = moments
    .flatMap((m) => [m.start, m.end])
    .filter((m): m is Moment => m !== null && m.minute !== null);
  if (seen.some((m) => m.offset === null) && seen.some((m) => m.offset !== null))
    return { fault: 'mixed_zones' };
  if (rule === 'nights' || rule === 'days') {
    const stays: Span[] = [];
    let missing = 0;
    for (const { start, end } of moments) {
      if (start === null || start.day === null) missing++;
      else stays.push({ from: start.day, to: (end?.day ?? start.day) + (rule === 'days' ? 1 : 0) });
    }
    return { result: covered(stays), ...lacking(missing) };
  }
  const spans: (Span & { text: string })[] = [];
  let missing = 0;
  for (const { row, start, end } of moments) {
    if (start === null || start.minute === null) {
      missing++;
      continue;
    }
    const from = instant(start);
    if (rule === 'booked' && end === null) missing++;
    const to = end === null ? from : instant({ ...end, day: end.day ?? start.day });
    // An event that ends "before" it starts and names no day ends after midnight.
    const past = to < from && end?.day === null ? to + 1440 : to;
    const text = textOf(end === null ? row['at'] : (row['until'] ?? row['to']));
    spans.push({ from, to: Math.max(from, past), text });
  }
  if (rule === 'free_from') {
    let latest: (typeof spans)[number] | undefined;
    for (const s of spans) if (latest === undefined || s.to > latest.to) latest = s;
    return latest === undefined ? lacking(missing) : { result: latest.text, ...lacking(missing) };
  }
  return { result: covered(spans), unit: 'min', ...lacking(missing) };
}

interface Span {
  from: number;
  to: number;
}
/** How much the spans cover, where they overlap only once. The work is that of the spans, however long each of them is. */
function covered(spans: readonly Span[]): number {
  let [all, until] = [0, -Infinity];
  for (const s of spans.toSorted((a, b) => a.from - b.from)) {
    all += Math.max(0, s.to - Math.max(s.from, until));
    until = Math.max(until, s.to);
  }
  return all;
}

const half = (n: number): number => Math.floor(n + 0.5);

/**
 * The columns that code fills: a share of a column, a sum of columns, a score by weights. A sum is of what is known,
 * and says what it lacks (`sayLack`). A share and a score need all that they stand on.
 */
function computed(
  c: Column,
  table: TableBlock,
  blocks: readonly Block[],
  state: State,
): (number | null)[] | null {
  const rows = table.rows.map((r) => r.cells);
  const counts = (_: unknown, i: number): boolean => table.rows[i]?.isTotal !== true;
  const read = (row: JsonObject, key: string): number | null => amountOf(row[key])?.n ?? null;
  if (c.kind === 'sum' && c.of !== undefined) {
    const keys = partsOf(c);
    return rows.map((row) => {
      const parts = keys.map((k) => read(row, k));
      if (keys.some((k) => isUnread(row[k]))) return null;
      return parts.every((p) => p === null) ? null : total(parts.filter((p) => p !== null));
    });
  }
  // Only what ranks or weighs needs the rows as they are judged.
  const whole = c.kind === 'share' || c.kind === 'score' ? rows.map(judged(table)) : [];
  if (c.kind === 'share') {
    const [key] = c.of ?? [];
    if (key === undefined) return null;
    const list = whole.map((row) => read(row, key));
    const counted = list.filter(counts);
    const known = counted.filter((n) => n !== null);
    const all = known.length < counted.length ? 0 : total(known);
    return list.map((n) => (n === null || all === 0 ? null : tidy((n / all) * 100)));
  }
  if (c.kind !== 'score' || c.parts === undefined) return null;
  const parts = c.parts.map((p) => {
    const list = whole.map((row) => read(row, p.field));
    const known = list.filter(counts).filter((n) => n !== null);
    const [low, high] = [Math.min(...known), Math.max(...known)];
    const control = blocks.find((b) => b.id === p.control);
    const held = p.control === undefined ? undefined : amountOf(state[p.control])?.n;
    let weight = p.weight ?? 1;
    if (held !== undefined)
      weight =
        control?.type === 'slider' && control.max > control.min
          ? (held - control.min) / (control.max - control.min)
          : held;
    const worth = (n: number): number =>
      low === high ? 1 : p.good === 'low' ? (high - n) / (high - low) : (n - low) / (high - low);
    return { weight: Math.max(0, weight), worth: list.map((n) => (n === null ? null : worth(n))) };
  });
  const sum = parts.reduce((a, p) => a + p.weight, 0);
  return rows.map((_, i) => {
    if (parts.some((p) => p.worth[i] === null)) return null;
    const score = parts.reduce(
      (a, p) => a + (p.worth[i] ?? 0) * (sum === 0 ? 1 / parts.length : p.weight / sum),
      0,
    );
    return half(tidy(score * 100));
  });
}

export const isComputed = (c: Column): boolean =>
  ((c.kind === 'sum' || c.kind === 'share') && c.of !== undefined) ||
  (c.kind === 'score' && c.parts !== undefined);

function fillTable(t: TableBlock, blocks: readonly Block[], state: State): TableBlock {
  let rows = t.rows;
  for (const column of t.columns) {
    const values = computed(column, { ...t, rows }, blocks, state);
    if (values === null) continue;
    rows = rows.map((r, i) => {
      // A part of the whole and a mark are said of a row, and not of a total of rows.
      if (r.isTotal === true && column.kind !== 'sum') return r;
      const others = omit(r.cells, column.key);
      const worth = values[i] ?? null;
      const v = worth === null || !holds(worth) ? null : worth;
      return { ...r, cells: v === null ? others : { ...others, [column.key]: v } };
    });
  }
  return rows === t.rows ? t : { ...t, rows };
}

/** The dots and the tints of a calendar, and the points of a chart that is drawn from rows. */
function fillFromRows(view: View, b: Block, state: State): Block {
  const own = b.type === 'calendar' || b.type === 'chart' ? b.rows : undefined;
  // What was drawn before its rows were left out still stands.
  if (view.blocks.some((x) => x.id === own && x.type === 'left_out')) return b;
  if (b.type === 'calendar') {
    const rows = countedRows(view, b, state) ?? [];
    const dated = rows
      .map((r) => ({ r, day: dayOf(r) }))
      .filter((d): d is { r: Row; day: number } => d.day !== null);
    const marks = [...new Set(dated.map((d) => d.day))].sort((x, y) => x - y).map(dayText);
    const { field } = b;
    if (b.rows === undefined || field === undefined) {
      if (marks.length > 0) return { ...b, marks };
      // The last row has gone to another month, and its dot with it. One without rows has the dots of the bot.
      const isDrawn = b.rows !== undefined || (b.events ?? []).length > 0;
      return isDrawn && b.marks !== undefined ? omit(b, 'marks') : b;
    }
    const byDay = new Map<number, number>();
    for (const d of dated) {
      const n = amountOf(d.r[field])?.n;
      if (n !== undefined) byDay.set(d.day, Math.max(n, byDay.get(d.day) ?? n));
    }
    const values = [...byDay].sort((x, y) => x[0] - y[0]).map(([at, value]) => ({ day: dayText(at), value }));
    return { ...b, marks, values };
  }
  const { rows: id, by } = b.type === 'chart' ? b : {};
  if (b.type !== 'chart' || id === undefined || by === undefined) return b;
  const from = view.blocks.find((x) => x.id === id);
  const all = (from === undefined ? null : countedRows(view, from, state)) ?? [];
  const rows = (inTime(all) ?? all).filter((r) => !isEmpty(r[by])).map(judged(from));
  const series = b.series.map((s) => {
    const { field } = s;
    return field === undefined ? s : { ...s, values: rows.map((r) => amountOf(r[field])?.n ?? null) };
  });
  return { ...b, x: rows.map((r) => textOf(r[by])), series };
}

interface Held {
  state: State;
  /** The date of the owner's day, for `until`. */
  today: string | undefined;
  found: (path: string, fault: DeriveFault) => void;
}

function fillValue(view: View, v: Value | undefined, at: string, held: Held): Value | undefined {
  const { state, today, found } = held;
  if (isWorked(v) && isOfTwo(v)) {
    const out = (id: string): boolean => view.blocks.some((b) => b.id === id && b.type === 'left_out');
    if (standsOn(v).some(out)) return v;
    const got = ofTwo(view, v, state, today);
    if (!('fault' in got)) return got;
    found(`${at}.${got.side}`, got.fault);
    return omit(v, 'result', 'total', 'missing');
  }
  if (!isWorked(v) || v.rule === undefined || v.of === undefined || v.of.source !== undefined) return v;
  const asked = omit(v, 'result', 'total', 'missing');
  const id = refName(v.of);
  const block = view.blocks.find((b) => b.id === id);
  // What was worked out before its rows were left out still stands.
  if (block?.type === 'left_out') return v;
  const rows = block && ruledRows(view, block, v, state);
  if (rows === undefined || rows === null) {
    found(`${at}.of`, 'no_such_rows');
    return asked;
  }
  const got = workOut(v, rows, state, block);
  if (failed(got) || isTooLarge(got.result)) {
    found(`${at}.of`, failed(got) ? got.fault : 'too_large');
    return asked;
  }
  const told = toldIn(v.unit, got);
  const filled = { ...asked, ...got, ...told };
  return told.unit === undefined ? omit(filled, 'unit') : filled;
}

const VALUES = ['aside', 'value', 'note', 'change', 'goal'] as const;

function fillBlock(view: View, b: Block, at: string, held: Held): Block {
  const out: Record<string, unknown> = { ...b };
  for (const key of VALUES) {
    const v = out[key];
    if (isWorked(v)) out[key] = fillValue(view, v, `${at}.${key}`, held);
  }
  if (b.type === 'list') {
    out['rows'] = b.rows.map((row, i) => {
      const { end, endNote } = row;
      if (!isWorked(end) && !isWorked(endNote)) return row;
      const filled = { ...row };
      if (isWorked(end)) filled.end = fillValue(view, end, `${at}.rows[${i}].end`, held) ?? end;
      if (isWorked(endNote))
        filled.endNote = fillValue(view, endNote, `${at}.rows[${i}].endNote`, held) ?? endNote;
      return filled;
    });
  }
  if (b.type === 'table') {
    delete out['foot'];
    // A finger's filter hides the rows that the foot counts, as it hides the totals that a bot wrote.
    const isWhole = held.state[aspect(b.id, 'where')] === undefined;
    const foot = (isWhole ? (b.total ?? []) : []).map((field, i) =>
      fillValue(view, { rule: 'sum', of: { block: b.id, field } }, `${at}.foot[${i}]`, held),
    );
    if (foot.length > 0) out['foot'] = foot;
  }
  return out as unknown as Block;
}

export interface Derived {
  view: View;
  faults: { path: string; code: DeriveFault }[];
}

/**
 * Works out every value of a view that names a rule. `state` moves the controls; without it they stand as sent. `today`
 * is the owner's date: days until another are counted anew with it, and without it they stand as they were.
 */
export function derive(view: View, state: State = {}, today?: string): Derived {
  const held = { ...stateOf(view), ...state };
  let now = arranged(view, state);
  // A value may stand on another that is worked out: a share of a sum, the best score of a table.
  for (let pass = 0; pass < 5; pass++) {
    const before = JSON.stringify(now);
    const faults: Derived['faults'] = [];
    const values: Held = { state: held, today, found: (path, code) => faults.push({ path, code }) };
    const filled = now.blocks.map((b) => (b.type === 'table' ? fillTable(b, now.blocks, held) : b));
    now = { ...now, blocks: filled };
    now = { ...now, blocks: now.blocks.map((b) => fillFromRows(now, b, held)) };
    const worked = now;
    now = { ...now, blocks: now.blocks.map((b, i) => fillBlock(worked, b, `blocks[${i}]`, values)) };
    if (isWorked(now.aside))
      now = { ...now, aside: fillValue(worked, now.aside, 'aside', values) ?? now.aside };
    if (JSON.stringify(now) === before) return { view: now, faults };
  }
  return { view: now, faults: [{ path: 'blocks', code: 'going_round' }] };
}

const SPANS: readonly (Rule | undefined)[] = ['booked'];

/** A value in words, as the fallback text and the lines of code say it. */
export function sayValue(v: Value | undefined, unit = ''): string {
  if (v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return sayAmount(v, unit);
  const { result } = v;
  if (result === undefined) return '–';
  const own = v.unit ?? unit;
  // The day of it is the day of the rows; what is said is the time.
  if (v.rule === 'free_from') return clockOf(String(result));
  if (v.rule === 'until' && typeof result === 'number') return sayUntil(result, own);
  if (typeof result !== 'number') return `${String(result)}${own === '' ? '' : ` ${own}`}`;
  if (SPANS.includes(v.rule) && (own === 'min' || own === '')) return saySpan(result);
  if (v.rule === 'progress' && v.total !== undefined)
    return `${sayNumber(result)} of ${sayNumber(v.total)}${own === '' ? '' : ` ${own}`}`;
  if (v.rule === 'share' || own === '%')
    return `${sayNumber(half(result * 10) / 10)}%${own === '%' || own === '' ? '' : ` ${own}`}`;
  return sayAmount(result, own);
}

/** "12 days", "today", "3 days ago". Words of the bot, such as "days to go", stand only while there are some. */
function sayUntil(days: number, unit: string): string {
  if (days === 0) return 'today';
  const n = Math.abs(days);
  const plain = `${sayNumber(n)} ${n === 1 ? 'day' : 'days'}`;
  return days < 0 ? `${plain} ago` : unit === '' || n === 1 ? plain : `${sayNumber(n)} ${unit}`;
}

/**
 * "1 cost not known": how many rows a number does not hold, and what these do not say where its column has a name. Where
 * a word stands in the cell, "included", something is known of it: "1 cost not counted".
 */
export function sayMissing(v: Value | undefined, view: View): string {
  if (!isWorked(v) || v.missing === undefined || v.missing <= 0) return '';
  const [n, { name, isWord }] = [sayNumber(v.missing), gapIn(v, view)];
  const how = isWord ? 'not counted' : 'not known';
  if (name === '') return `${n} ${how}`;
  return v.missing === 1 ? `1 ${name} ${how}` : `${name} ${how} for ${n}`;
}

const MOST_OF_A_WORD = 40;
/** What stands in a cell in place of a number: "included", "yes". */
function wordOf(v: Row[string] | undefined): string {
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  const letters = Array.from(textOf(v).trim());
  return letters.length > MOST_OF_A_WORD ? `${letters.slice(0, MOST_OF_A_WORD).join('')}…` : letters.join('');
}

/** The columns that the rows of a table are ranked by. */
const rankedBy = (b: Block): string[] =>
  b.type !== 'table'
    ? []
    : [
        ...(b.sort === undefined ? [] : [b.sort.replace(/^-/, '')]),
        ...b.columns.flatMap((c) => (c.kind === 'score' ? (c.parts ?? []).map((p) => p.field) : [])),
      ];

/**
 * "fees not known": what a sum inside a row lacks. A word in the cell is said as it stands, and then why the row is not
 * among the ranked ones: "fees included, not ranked". Empty for all else, and for a sum that is whole.
 */
export function sayLack(block: Block, row: Row, key: string): string {
  const lacks = new Lacks(block).of(row);
  if (!lacks.isPart(key)) return '';
  const lacked = lacks.in(key);
  const said = lacked
    .filter((k) => !isEmpty(row[k]))
    .map((k) => `${columnOf(block, k)} ${wordOf(row[k])}`.trim());
  const names = lacked.filter((k) => isEmpty(row[k])).map((k) => columnOf(block, k));
  const isLeftOut = said.length > 0 && rankedBy(block).some((k) => lacks.isPart(k));
  if (names.length > 2 || names.includes('')) said.push(`${sayNumber(names.length)} not known`);
  else if (names.length > 0) said.push(`${names.join(', ')} not known`);
  return [...said, ...(isLeftOut ? ['not ranked'] : [])].join(', ');
}

/** What rows lack: the name of the one column it is, else none, and whether a word stands there in place of a number. */
export interface Gap {
  name: string;
  isWord: boolean;
}
const NO_NAME: Gap = { name: '', isWord: false };
export const oneName = (names: readonly string[]): string =>
  names.every((name) => name === names[0]) ? (names[0] ?? '') : '';

function gapIn(w: Worked, view: View): Gap {
  if (w.of !== undefined) return gapOf(w, view);
  const sides = [w.a, w.b].flatMap((side) => lackedBy(side, view));
  return { name: oneName(sides.map((s) => s.name)), isWord: sides.some((s) => s.isWord) };
}
/** What one side of a rule over two values may lack, or nothing at all. */
function lackedBy(side: Operand | undefined, view: View): Gap[] {
  if (typeof side === 'object') return [gapOf(side, view)];
  if (typeof side !== 'string') return [];
  const block = view.blocks.find((b) => b.id === side);
  if (block?.type === 'slider' || block?.type === 'stepper') return [];
  if (block === undefined) {
    const cell = cellIn(view, side);
    if (cell === undefined) return amountOf(side) === null && dayIn(side) === null ? [NO_NAME] : [];
    const lacked = new Lacks(cell.block).of(cell.row).in(cell.field);
    return [{ name: '', isWord: lacked.some((k) => !isEmpty(cell.row[k])) }];
  }
  if (block.type !== 'stat') return [NO_NAME];
  if (!isWorked(block.value) || block.value.missing === undefined) return [];
  return [block.value.of === undefined ? NO_NAME : gapOf(block.value, view)];
}

/** The rules that need a number of each row. For the others a word or a date is a value like any. */
const OF_NUMBERS: readonly (Rule | undefined)[] = ['sum', 'mean', 'share', 'change'];

function gapOf(w: Asks, view: View): Gap {
  const block = view.blocks.find((b) => b.id === w.of?.block);
  return gapAmong(w, block, block === undefined ? [] : (countedRows(view, unfiltered(block)) ?? []));
}
type Asks = Pick<Worked, 'rule' | 'of' | 'where'>;

/** What these rows of a block lack for a rule over them: in its own field, and in the one that its filter judges by. */
export function gapAmong(w: Asks, block: Block | undefined, rows: readonly Row[]): Gap {
  const needsNumber = OF_NUMBERS.includes(w.rule);
  const own = w.rule === 'count' ? undefined : (w.of?.field ?? (needsNumber ? 'end' : undefined));
  const judgedBy = hasEnds(w.where) ? w.where.field : undefined;
  const asked = [...new Set([own, judgedBy])].filter((f) => f !== undefined);
  const lacks = new Lacks(block);
  const gaps = asked.map((field) => {
    const isValue = (row: Row): boolean =>
      !lacks.isSum(field) &&
      !isEmpty(row[field]) &&
      (momentOf(row[field]) !== null || !(needsNumber || field === judgedBy));
    const found = rows.map((row) => ({ row, keys: isValue(row) ? [] : lacks.of(row).in(field) }));
    return {
      ...{ field, keys: found.flatMap((f) => f.keys) },
      isWord: found.some(({ row, keys }) => keys.some((k) => !isEmpty(row[k]))),
    };
  });
  const open = gaps.filter((g) => g.keys.length > 0);
  const isWord = open.some((g) => g.isWord);
  const fields = open.length === 0 ? asked : open.map((g) => g.field);
  const named = new Set(isWord ? open.flatMap((g) => g.keys) : fields);
  return { name: oneName([...named].map((key) => columnOf(block, key))), isWord };
}
function columnOf(block: Block | undefined, field: string | undefined): string {
  const title = block?.type === 'table' ? block.columns.find((c) => c.key === field)?.title : undefined;
  return (title?.split(/[,(]/)[0] ?? '')
    .split(' ')
    .filter((word) => word !== '')
    .map((word) => (word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase()))
    .join(' ');
}
