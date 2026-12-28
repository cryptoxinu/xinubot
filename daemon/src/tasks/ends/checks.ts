import type { RuleCheck, TaskJson, TaskRule, TaskSource } from '../schema/types.ts';
import { checksOf } from '../rules/held.ts';
import { hasPlace } from '../rules/places.ts';
import { openLimits } from '../teach/checks.ts';
import type { RuleRow, SourceRow } from '../plan-types.ts';
import { between, inUnitOf, measureOf } from './measure.ts';
import { type Result, type ResultRow, figureOf, isSameField, textOf } from './rows.ts';

type Of<K extends RuleCheck['kind']> = Extract<RuleCheck, { kind: K }>;
/** Whether a row is what a rule says. `unknown`: it does not say, or it says it in another unit. */
type Holds = 'yes' | 'no' | 'unknown';

/** Whether a row keeps within a limit. Like is held against like: the same field, the same currency, the whole price. */
export function isWithin(row: ResultRow, c: Of<'limit'>): Holds {
  const is = figureOf(row, c.field);
  const most = measureOf(c.value);
  if (is === null || most === null) return 'unknown';
  const over = between(is, inUnitOf(most, is));
  if (over === null) return 'unknown';
  if (is.isAtLeast === true)
    return c.op === 'max' ? (over > 0 ? 'no' : 'unknown') : over >= 0 ? 'yes' : 'unknown';
  return (c.op === 'max' ? over <= 0 : over >= 0) ? 'yes' : 'no';
}

const plain = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
const escaped = (s: string): string => s.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** "1 stop" has a stop; "no stop", "0 stops" and "nonstop" have none. */
function has(text: string, value: string): boolean {
  const form = new RegExp(`(?<![\\p{L}\\p{N}])${escaped(plain(value))}(?:s|es)?(?![\\p{L}\\p{N}])`, 'gu');
  const all = [...plain(text).matchAll(form)];
  return all.some(
    (m) =>
      !/(?:^|[^\p{L}\p{N}])(?:no|not|non|without|0|zero|kein\p{L}*|ohne|sans|sin)[\s-]$/u.test(
        plain(text).slice(0, m.index),
      ),
  );
}
/** Whether a row is one of those that the owner wants left out. */
export function isLeftOut(row: ResultRow, { field, op, value }: Of<'leave_out'>): Holds {
  const text = textOf(row, field);
  if (text === undefined) return 'unknown';
  if (op === 'has') return has(text, value) ? 'yes' : 'no';
  if (op === 'gt' || op === 'lt') {
    const [is, than] = [figureOf(row, field), measureOf(value, field.toLowerCase())];
    const over = is === null || than === null ? null : between(is, inUnitOf(than, is));
    if (over === null) return 'unknown';
    if (is?.isAtLeast === true)
      return op === 'gt' && over > 0 ? 'yes' : op === 'lt' && over >= 0 ? 'no' : 'unknown';
    return (op === 'gt' ? over > 0 : over < 0) ? 'yes' : 'no';
  }
  const [x, y] = [measureOf(text, field.toLowerCase()), measureOf(value, field.toLowerCase())];
  const isSame = plain(text) === plain(value) || (x !== null && y !== null && between(x, y) === 0);
  return isSame === (op === 'eq') ? 'yes' : 'no';
}

/** Null: the two cannot be held against each other. */
function compared(x: ResultRow, y: ResultRow, by: Of<'order'>['by'][number]): number | null {
  const [a, b] = [figureOf(x, by.field), figureOf(y, by.field)];
  const way = by.dir === 'asc' ? 1 : -1;
  if (a !== null && b !== null) {
    const d = between(a, b);
    return d === null ? null : d * way;
  }
  const [s, t] = [textOf(x, by.field), textOf(y, by.field)];
  // Where one of them is a figure the other one is not known.
  if (s === undefined || t === undefined || a !== null || b !== null || /\d/u.test(s + t)) return null;
  return plain(s) < plain(t) ? -way : plain(s) > plain(t) ? way : 0;
}
/** The unit in which most rows say a field, which is the one that they are ordered in. */
function commonUnit(rows: readonly ResultRow[], field: string): string | null {
  const units = Map.groupBy(
    rows.flatMap((r) => figureOf(r, field) ?? []),
    (m) => m.unit,
  );
  return [...units].toSorted(([, a], [, b]) => b.length - a.length)[0]?.[0] ?? null;
}
/**
 * The rows of each kind in the owner's order; kinds stay as they came. A row that does not say what it is ordered by, or
 * says it in another currency, stands behind the others and is named.
 */
export function inOrderOf(
  rows: readonly ResultRow[],
  { by }: Of<'order'>,
): { rows: ResultRow[]; unsure: ResultRow[] } {
  const unsure: ResultRow[] = [];
  const kinds = [...Map.groupBy(rows, (r) => r.kind).values()].map((of) => {
    const [first] = by;
    const unit = first === undefined ? null : commonUnit(of, first.field);
    const isKnown = (r: ResultRow): boolean => {
      if (first === undefined) return true;
      const f = figureOf(r, first.field);
      return unit === null ? textOf(r, first.field) !== undefined : f !== null && f.unit === unit;
    };
    const known = of.filter(isKnown);
    const rest = of.filter((r) => !known.includes(r));
    unsure.push(...rest);
    const sorted = known.toSorted((x, y) => {
      for (const b of by) {
        const d = compared(x, y, b);
        if (d !== null && d !== 0) return d;
      }
      return 0;
    });
    return [...sorted, ...rest];
  });
  return { rows: kinds.flat(), unsure };
}

/** By all rules on the order: the one that was said last orders first, and the others within it. */
function ordered(
  given: readonly ResultRow[],
  checks: readonly { rule: string; c: RuleCheck }[],
): { rows: ResultRow[]; moved: string[] } {
  let rows = [...given];
  const moved: string[] = [];
  for (const { rule, c } of checks) {
    if (c.kind !== 'order') continue;
    const next = inOrderOf(rows, c).rows;
    if (isOther(next, rows)) moved.push(rule);
    rows = next;
  }
  return { rows, moved };
}
const isOther = (x: readonly ResultRow[], y: readonly ResultRow[]): boolean => x.some((r, i) => r !== y[i]);
const checksIn = (task: Pick<TaskJson, 'rules' | 'sources'>): { rule: string; c: RuleCheck }[] =>
  task.rules.flatMap((rule) => checksOf(rule, task.sources).map((c) => ({ rule: rule.id, c })));

export interface Mended {
  result: Result;
  /** What code did by which rule, in words for the owner. */
  said: { rule: string; did: 'left_out' | 'added' | 'ordered'; words: string }[];
}
/** What code can put right by the rules, it puts right and says: rows left out, the order, a field that must be shown. */
export function mended(task: Pick<TaskJson, 'rules' | 'sources'>, given: Result): Mended {
  let result = given;
  const said: Mended['said'] = [];
  const checks = task.rules.flatMap((rule) =>
    checksOf(rule, task.sources).map((c) => ({ rule: rule.id, c })),
  );
  for (const { rule, c } of checks)
    if (c.kind === 'leave_out') {
      const rows = result.rows.filter((r) => isLeftOut(r, c) !== 'yes');
      const n = result.rows.length - rows.length;
      if (n > 0)
        said.push({ rule, did: 'left_out', words: `left out ${n} ${n === 1 ? 'row' : 'rows'} by your rule` });
      result = { ...result, rows };
    } else if (c.kind === 'must_show' && !result.fields.some((f) => isSameField(f, c.field))) {
      result = { ...result, fields: [...result.fields, c.field] };
      said.push({ rule, did: 'added', words: `added a column for ${c.field} by your rule` });
    }
  const { rows, moved } = ordered(result.rows, checks);
  said.push(...moved.map((rule) => ({ rule, did: 'ordered' as const, words: 'put in order by your rule' })));
  result = { ...result, rows };
  return { result, said };
}

export interface Ended {
  /** Null when the answer is plain text or a file, of which code reads no rows. */
  result: Result | null;
  sources: readonly SourceRow[];
  /** Source ids with a code or membership in this space, as on the teaching receipt. */
  codes: ReadonlySet<string>;
}
const kept: Pick<RuleRow, 'state' | 'by'> = { state: 'kept' };
type Found = Pick<RuleRow, 'state' | 'by'>;
const MOST_NAMED = 3;
const named = (labels: readonly string[]): string => {
  const all = [...new Set(labels)];
  const more = all.length - MOST_NAMED;
  return more > 0 ? `${all.slice(0, MOST_NAMED).join(', ')} and ${more} more` : all.join(', ');
};

/** How one check stands at the end. A check that was held before each act is kept, for nothing passed it. */
function found(
  c: RuleCheck,
  task: Pick<TaskJson, 'rules' | 'sources'>,
  { result, sources, codes }: Ended,
): Found {
  const labelOf = (id: string): string => task.sources.find((s) => s.id === id)?.label ?? id;
  const ofRows = (rows: readonly ResultRow[], field: string): string =>
    named(
      rows.map(
        (r) => `${labelOf(r.source)}${textOf(r, field) === undefined ? '' : ` (${textOf(r, field) ?? ''})`}`,
      ),
    );
  const unread: Found = { state: 'not_checked', by: 'the answer has no rows that I can check' };
  switch (c.kind) {
    case 'limit': {
      if (result === null || result.rows.length === 0) return result === null ? unread : kept;
      const over = result.rows.filter((r) => isWithin(r, c) === 'no');
      if (over.length > 0) return { state: 'broken', by: ofRows(over, c.field) };
      const open = result.rows.filter((r) => isWithin(r, c) === 'unknown');
      return open.length === 0
        ? kept
        : { state: 'not_checked', by: `no ${c.field} to compare with it at ${ofRows(open, c.field)}` };
    }
    case 'leave_out': {
      if (result === null) return unread;
      const left = result.rows.filter((r) => isLeftOut(r, c) === 'yes');
      if (left.length > 0) return { state: 'broken', by: ofRows(left, c.field) };
      const open = result.rows.filter((r) => isLeftOut(r, c) === 'unknown');
      return open.length === 0
        ? kept
        : { state: 'not_checked', by: `no ${c.field} given at ${ofRows(open, c.field)}` };
    }
    case 'order': {
      if (result === null) return unread;
      if (isOther(ordered(result.rows, checksIn(task)).rows, result.rows))
        return { state: 'broken', by: 'another order' };
      const { unsure } = inOrderOf(result.rows, c);
      const field = c.by[0]?.field ?? '';
      return unsure.length === 0
        ? kept
        : { state: 'not_checked', by: `no ${field} to compare at ${ofRows(unsure, field)}` };
    }
    case 'must_show': {
      if (result === null) return unread;
      if (!result.fields.some((f) => isSameField(f, c.field)))
        return { state: 'broken', by: `no ${c.field}` };
      const without = result.rows.filter((r) => textOf(r, c.field) === undefined);
      return without.length === 0
        ? kept
        : { state: 'broken', by: `no ${c.field} at ${ofRows(without, c.field)}` };
    }
    case 'sources_all': {
      const stateOf = (s: TaskSource): SourceRow | undefined => sources.find((x) => x.id === s.id);
      const open = task.sources.filter((s) => !isAccounted(stateOf(s)));
      // Code cannot see a place without an address, nor in an answer without rows what of a page came into it.
      const canTell = (s: TaskSource): boolean =>
        hasPlace(s) && (result !== null || stateOf(s)?.state !== 'read');
      const left = open.filter(canTell);
      if (left.length > 0) return { state: 'broken', by: named(left.map((s) => s.label)) };
      return open.length === 0
        ? kept
        : { state: 'not_checked', by: `whether the answer has ${named(open.map((s) => s.label))}` };
    }
    case 'codes_all': {
      const withCode = task.sources.filter((s) => codes.has(s.id));
      const rowsOf = (id: string): ResultRow[] => (result?.rows ?? []).filter((r) => r.source === id);
      const isOver = (id: string): boolean => sources.find((x) => x.id === id)?.why !== undefined;
      const untried = withCode.filter(
        (s) => !isOver(s.id) && !rowsOf(s.id).some((r) => r.code !== undefined),
      );
      if (untried.length > 0) return { state: 'broken', by: named(untried.map((s) => s.label)) };
      const open = withCode.filter(
        (s) => !isOver(s.id) && rowsOf(s.id).every((r) => (r.code ?? 'unknown') === 'unknown'),
      );
      return open.length === 0
        ? kept
        : { state: 'not_checked', by: `whether the code was taken at ${named(open.map((s) => s.label))}` };
    }
    case 'never_act':
    case 'ask_before':
    case 'never_site':
    case 'ask_site':
    case 'only_sites':
    case 'account_at':
    case 'in_order':
      return kept;
  }
}
/** It is in the result, or it is known why it is not. */
export const isAccounted = (s: SourceRow | undefined): boolean =>
  s !== undefined && (s.why !== undefined || (s.state === 'read' && s.rows > 0));

const WORST: readonly RuleRow['state'][] = ['broken', 'not_checked', 'kept'];
function ofRule(rule: TaskRule, task: Pick<TaskJson, 'rules' | 'sources'>, ended: Ended): RuleRow {
  const all = checksOf(rule, task.sources).map((c) => found(c, task, ended));
  if (all.length === 0) return { id: rule.id, state: 'not_checked' };
  const state = WORST.find((s) => all.some((f) => f.state === s)) ?? 'not_checked';
  const by = all.flatMap((f) => (f.state === state && f.by !== undefined ? [f.by] : []));
  const { limits } = openLimits(rule, [...task.sources]);
  // What the check does not hold is never counted as kept with it.
  if (state === 'kept' && limits.length > 0)
    return { id: rule.id, state: 'not_checked', by: `all but ${named(limits)}` };
  return { id: rule.id, state, ...(by.length === 0 ? {} : { by: by.join('; ') }) };
}
/** How each rule of the task stands, in the order in which the owner said them. */
export const rulesAt = (task: Pick<TaskJson, 'rules' | 'sources'>, ended: Ended): RuleRow[] =>
  task.rules.map((r) => ofRule(r, task, ended));

/** What is missing of a comparison although no rule asks for it: each place, and each place whose code was not tried. */
export function missingOf(task: Pick<TaskJson, 'rules' | 'sources' | 'result'>, ended: Ended): string[] {
  if (task.result.form !== 'comparison') return [];
  return (['sources_all', 'codes_all'] as const).flatMap((kind) => {
    if (task.rules.some((r) => r.check?.kind === kind)) return [];
    const f = found({ kind }, task, ended);
    return f.state === 'kept' ? [] : [f.by ?? ''];
  });
}
