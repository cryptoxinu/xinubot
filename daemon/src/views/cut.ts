import type { Block, Filter, ListBlock, TableBlock, View } from '@xinu/proto';
import { gapAmong, oneName } from './derive.ts';
import { type Amount, amountOf, clockOf, instant, momentOf, sayAmount, sayNumber } from './numbers.ts';
import {
  type Row,
  type State,
  blockRows,
  flat,
  hasEnds,
  isOpen,
  judged,
  matches,
  stateOf,
  textOf,
} from './rows.ts';
import { aspect, sorted } from './local.ts';

/** What a card shows of a view, and what it says of the rest (R-404, R-406). `Rules/Cut.swift` in XinuKit does the same. */
export const CARD = { more: 3, rows: 3, controls: 2 } as const;

/** What a cut hides: how many, up to two names, and the range of their values where they have one. */
export interface More {
  count: number;
  names: string[];
  others: number;
  valued?: { count: number; from: number; to: number; unit: string };
}

interface Seen {
  name: string;
  time: string | null;
  value: Amount | null;
  pick: boolean;
  keep: boolean;
  /** A total of other rows. */
  total: boolean;
  group: string;
}

const CONTROLS = ['choice', 'slider', 'stepper', 'picker', 'field', 'button', 'timer'];
const LAYOUTS = ['section', 'tabs'];
export const isControl = (b: Block): boolean => CONTROLS.includes(b.type);

/** The key of the column that a row is judged by: the one that decides, else the total, else the last with money. */
export function valueColumn(t: TableBlock): string | undefined {
  const found =
    t.columns.find((c) => c.decides === true) ??
    t.columns.find((c) => t.total?.includes(c.key) === true) ??
    t.columns.findLast((c) => c.kind === 'money' || c.kind === 'sum') ??
    t.columns.findLast((c) => ['number', 'score', 'percent', 'share'].includes(c.kind ?? ''));
  return found?.key;
}

const isKept = (row: Row): boolean => row['keep'] === true || row['state'] === 'not_checked';

function seen(block: Block, row: Row, judge: (row: Row) => Row): Seen {
  const own = {
    pick: row['pick'] === true,
    keep: isKept(row),
    total: row['isTotal'] === true,
    group: textOf(row['group']),
  };
  if (block.type === 'table') {
    const key = valueColumn(block);
    const column = block.columns.find((c) => c.key === key);
    const amount = key === undefined ? null : amountOf(judge(row)[key]);
    const unit = amount?.unit === '' ? (column?.unit ?? '') : (amount?.unit ?? '');
    return {
      ...own,
      name: textOf(row[block.columns[0]?.key ?? '']),
      time: null,
      value: amount && { n: amount.n, unit },
    };
  }
  const amount = amountOf(row['end']);
  const unit = block.type === 'list' ? (block.unit ?? '') : '';
  const at = momentOf(row['at']);
  return {
    ...own,
    name: textOf(row['title']),
    time: at === null || at.minute === null ? null : clockOf(textOf(row['at'])),
    value: amount && { n: amount.n, unit: amount.unit === '' ? unit : amount.unit },
  };
}

function moreOf(hidden: readonly Seen[]): More | null {
  if (hidden.length === 0) return null;
  const say = (s: Seen): string => {
    if (s.time !== null) return `${s.name} at ${s.time}`;
    return hidden.length === 1 && s.value !== null && s.value.unit !== ''
      ? `${s.name}, ${sayAmount(s.value.n, s.value.unit)}`
      : s.name;
  };
  const names = hidden.slice(0, 2).map(say);
  const more: More = { count: hidden.length, names, others: hidden.length - names.length };
  const values = hidden.flatMap((s) => (s.value === null ? [] : [s.value]));
  const units = new Set(values.map((v) => v.unit));
  if (hidden.length <= 2 || units.size !== 1 || units.has('') || values.length < 2) return more;
  const list = values.map((v) => v.n);
  const [unit = ''] = units;
  return { ...more, valued: { count: values.length, from: Math.min(...list), to: Math.max(...list), unit } };
}

/** "2 more: Dentist at 15:30, Pick up the print at 18:00", "3 more, from 240 to 301 EUR". */
export function sayMore(m: More): string {
  const { valued: v } = m;
  if (v === undefined) {
    const rest = m.others === 0 ? '' : ` and ${m.others} ${m.others === 1 ? 'other' : 'others'}`;
    return `${m.count} more: ${m.names.join(m.names.some((n) => n.includes(',')) ? '; ' : ', ')}${rest}`;
  }
  const range =
    v.from === v.to
      ? `at ${sayAmount(v.from, v.unit)}`
      : `from ${sayNumber(v.from, v.unit)} to ${sayAmount(v.to, v.unit)}`;
  return v.count === m.count ? `${m.count} more, ${range}` : `${m.count} more, ${v.count} of them ${range}`;
}

/** "2 more: Paint, Lamps; also Net, VAT": a total that stands over the last one is no row that is counted, and is named. */
function lineOf(more: More | null, totals: readonly Seen[]): string | null {
  if (totals.length === 0) return more === null ? null : sayMore(more);
  const rest = totals.length - 2;
  const names = totals.slice(0, 2).map((s) => s.name);
  const also = `${names.join(', ')}${rest <= 0 ? '' : ` and ${rest} ${rest === 1 ? 'other' : 'others'}`}`;
  return more === null ? `Also ${also}` : `${sayMore(more)}; also ${also}`;
}

export interface CutGroup {
  group: string;
  /** The rows that stand, as places in the block. */
  rows: number[];
  more: More | null;
  line: string | null;
}

/**
 * The rows of a block in the order they stand: sorted, filtered and shuffled as the state says. A total row stands below
 * what is sorted or shuffled, and goes when a finger has taken out rows that it is a total of.
 */
export function standing(
  view: View,
  block: Block,
  state: State = stateOf(view),
): { index: number; row: Row }[] {
  const bare = 'where' in block ? { ...block, where: undefined } : block;
  const all = (blockRows(view, bare as Block, state) ?? []).map((row, index) => ({ row, index }));
  const judge = judged(block);
  const wheres = [(block as ListBlock).where, state[aspect(block.id, 'where')] as ListBlock['where']];
  const stands = all.filter(({ row }) =>
    wheres.every((w) => w === undefined || matches(judge(row), w, state)),
  );
  const isTotal = (e: { row: Row }): boolean => e.row['isTotal'] === true;
  const kept = wheres[1] === undefined ? stands : stands.filter((e) => !isTotal(e));
  const below = (list: typeof kept): typeof kept => [
    ...list.filter((e) => !isTotal(e)),
    ...kept.filter(isTotal),
  ];
  const order = state[aspect(block.id, 'order')];
  if (Array.isArray(order)) {
    const place = (e: { row: Row; index: number }): number => {
      const at = order.indexOf(textOf(e.row['id']) || String(e.index));
      return at < 0 ? order.length : at;
    };
    return below(kept.toSorted((a, b) => place(a) - place(b) || a.index - b.index));
  }
  const by = state[aspect(block.id, 'sort')] ?? (block as ListBlock).sort;
  if (typeof by !== 'string') return kept;
  return below(
    sorted(
      kept.map((k) => judge(k.row)),
      by,
    ).flatMap((i) => kept[i] ?? []),
  );
}

/**
 * "1 not shown: total not known": the rows that a filter leaves out though nobody can tell whether they fit. Empty where
 * there is none. What keeps a row out for sure, another part of a filter among it, is no such thing.
 */
export function sayUnshown(view: View, block: Block, state: State = stateOf(view)): string {
  if (block.type !== 'list' && block.type !== 'table') return '';
  const wheres = [block.where, state[aspect(block.id, 'where')] as Filter | undefined].filter(
    (w) => w !== undefined,
  );
  if (!wheres.some(hasEnds)) return '';
  const judge = judged(block);
  const open = (row: Row, w: Filter): boolean => isOpen(judge(row), w, state);
  const rows = block.rows
    .filter((r) => r.isTotal !== true)
    .map(flat)
    .filter(
      (row) =>
        wheres.some((w) => open(row, w)) &&
        wheres.every((w) => open(row, w) || matches(judge(row), w, state)),
    );
  if (rows.length === 0) return '';
  const gaps = wheres.flatMap((where) => {
    const own = rows.filter((row) => open(row, where));
    return own.length === 0 ? [] : [gapAmong({ rule: 'count', where }, block, own)];
  });
  const name = oneName(gaps.map((g) => g.name));
  const how = gaps.some((g) => g.isWord) ? 'not counted' : 'not known';
  const why =
    name === '' ? `not known whether ${rows.length === 1 ? 'it fits' : 'they fit'}` : `${name} ${how}`;
  return `${sayNumber(rows.length)} not shown: ${why}`;
}

/** The first row that is not over: by its state, else by the clock where rows have a time. */
function firstOpen(
  rows: readonly (Seen & { index: number })[],
  block: Block,
  source: readonly Row[],
  now?: string,
): number {
  if (block.type !== 'timeline' && !(block.type === 'calendar' && block.kind === 'day')) return 0;
  const at = now === undefined ? null : momentOf(now);
  const over = (r: { index: number }): boolean => {
    const row = source[r.index] ?? {};
    if (row['state'] !== undefined) return row['state'] === 'done';
    const end = momentOf(row['until']) ?? momentOf(row['at']);
    return at !== null && end !== null && end.minute !== null && instant(end) <= instant(at);
  };
  const first = rows.findIndex((r) => !over(r));
  return first < 0 ? Math.max(0, rows.length - 1) : first;
}

/**
 * At most `limit` rows a group, and the last total row below them. A pick, a row that was not checked and one that failed
 * are never cut. What happens in order is shown from where it stands now, with the last thing done before it.
 */
export function cutRows(
  view: View,
  block: Block,
  o: { state?: State; limit?: number; now?: string } = {},
): CutGroup[] {
  const grid = block.type === 'calendar' && block.kind !== 'day';
  const limit = grid ? Infinity : (o.limit ?? CARD.rows);
  const standingRows = standing(view, block, o.state);
  const source: Row[] = [];
  for (const { index, row } of standingRows) source[index] = row;
  const judge = judged(block);
  const rows = standingRows.map(({ index, row }) => ({ index, ...seen(block, row, judge) }));
  const groups = [...new Set(rows.map((r) => r.group))];
  return groups.map((group) => {
    const own = rows.filter((r) => r.group === group);
    // A total is none of the rows that are counted.
    const mine = own.filter((r) => !r.total);
    const total = own.findLast((r) => r.total);
    const open = firstOpen(mine, block, source, o.now);
    // The last three of a day that is over, never an empty card.
    const from = Math.min(
      Math.max(0, open - (block.type === 'timeline' ? 1 : 0)),
      Math.max(0, mine.length - limit),
    );
    const held = mine.filter((r) => r.keep || r.pick);
    const free = mine
      .filter((r, i) => i >= from && !r.keep && !r.pick)
      .slice(0, Math.max(0, limit - held.length));
    const stand = new Set(
      [...held, ...free, ...own.filter((r) => r === total || (r.total && r.keep))].map((r) => r.index),
    );
    const hidden = (r: { index: number }): boolean => !stand.has(r.index);
    const more = moreOf([...mine.slice(from).filter(hidden), ...mine.slice(0, from).filter(hidden)]);
    return {
      group,
      rows: own.filter((r) => stand.has(r.index)).map((r) => r.index),
      more,
      line: lineOf(
        more,
        own.filter((r) => r.total && hidden(r)),
      ),
    };
  });
}

/**
 * The blocks of the card: the lead and at most three more in the order of `blocks`, two of them controls. A warning, a part that was left
 * out and what was not checked are among them, and stand
 * even where they are more than three. A layout of rows of stats is one block.
 */
export function cardBlocks(view: View, given: State = {}): string[] {
  const state = { ...stateOf(view), ...given };
  const stands = (b: Block): boolean => b.when === undefined || matches(state, b.when, state);
  const inside = new Set(
    view.blocks.flatMap((b) => (b.type === 'columns' || b.type === 'strip' ? b.blocks : [])),
  );
  const formed = new Set(
    view.blocks.flatMap((b) => [
      ...(b.type === 'section' ? b.blocks : []),
      ...(b.type === 'chart' && b.range !== undefined ? [b.range] : []),
    ]),
  );
  const never = (b: Block): boolean =>
    (b.type === 'text' && b.kind === 'warning') ||
    b.type === 'left_out' ||
    ((b.type === 'list' || b.type === 'timeline') && (blockRows(view, b, state) ?? []).some(isKept));
  const all = view.blocks.filter(stands);
  const lead = all.find((b) => b.id === view.lead) ?? all[0];
  let room: number = CARD.more - all.filter((b) => b !== lead && never(b)).length;
  let controls: number = CARD.controls;
  const kept = all.filter((b) => {
    if (b === lead || never(b)) return true;
    if (LAYOUTS.includes(b.type) || inside.has(b.id)) return false;
    if (isControl(b) && (formed.has(b.id) || controls-- <= 0)) return false;
    return room-- > 0;
  });
  return [...(lead === undefined ? [] : [lead]), ...kept.filter((b) => b !== lead)].map((b) => b.id);
}
