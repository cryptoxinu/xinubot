import type { Action, Block, Value, View } from '@xinu/proto';
import type { CheckContext } from './check.ts';
import { leftOutText, without, withoutActions } from './compose.ts';
import { failed, workOut } from './derive.ts';
import { momentOf } from './numbers.ts';
import type { Report } from './report.ts';
import { type Row, blockRows, flat, isEmpty, isWorked, same, stateOf, textOf, omit } from './rows.ts';
import type { SourceRows } from './source-query.ts';
import { namesSource, withRowsOf } from './source-rows.ts';

/** What a source of the owner holds is taken from there and never from the bot (rules 8 and 9). */

/** What the sources of a view gave, by their names in it: null where nobody has built one yet. */
type Read = ReadonlyMap<string, SourceRows | { refused: string } | null>;

export function withSources(view: View, bad: ReadonlySet<string>, ctx: CheckContext, report: Report): View {
  const read: Read = new Map((view.sources ?? []).map((s) => [s.id, ctx.rows(s)]));
  const closed = new Set([...read].filter(([, rows]) => rows === null).map(([id]) => id));
  const notYet = (b: Block): Block => {
    const title = 'title' in b ? b.title : 'label' in b ? b.label : undefined;
    const text = leftOutText(title, 'not_yet', ctx.bot.name);
    return report.mended(`blocks.${b.id}`, 'not_yet', {
      type: 'left_out',
      id: b.id,
      was: b.type,
      why: 'not_yet',
      text,
    });
  };
  const isRefused = (id: string): boolean => {
    const got = read.get(id);
    return got !== undefined && got !== null && 'refused' in got;
  };
  const blocks = view.blocks.map((b): Block => {
    if (valuesOf(b).some((v) => closed.has(sourceOf(v)))) return notYet(b);
    // A change of something else leaves a part as it was drawn, also when its file is not to be had any more.
    const stood = ctx.untouched?.get(b.id);
    if (stood !== undefined && [namesSource(b) ? b.source : '', ...valuesOf(b).map(sourceOf)].some(isRefused))
      return stood;
    let now = b;
    if (namesSource(b)) {
      const rows = read.get(b.source);
      if (rows === null) {
        // Its rows stand as the bot read them. A tick that no lane writes down yet is no tick.
        if (b.rows.length === 0) return notYet(b);
        now = report.mended(
          `blocks.${b.id}.source`,
          'not_yet',
          b.type === 'list' ? omit(b, 'source') : omit(b, 'source'),
        );
      } else if (rows !== undefined && 'refused' in rows)
        report.fault(`blocks.${b.id}.source`, 'no_such_source', rows.refused);
      else if (rows !== undefined) now = withRowsOf(b, rows, report);
    }
    return withValues(now, read, report);
  });
  const { sources: all = [], ...rest } = view;
  const sources = all.filter((s) => !closed.has(s.id));
  const aside = valueIn(read, report)(view.aside, 'aside');
  const now: View = {
    ...{ ...rest, blocks },
    ...(aside === undefined ? {} : { aside }),
    ...(sources.length === 0 ? {} : { sources }),
  };
  const readOnly = new Set(
    [...read].filter(([, r]) => r === null || !('writes' in r && r.writes)).map(([id]) => id),
  );
  const waiting = (view.actions ?? []).filter(
    // A step that no system declared for this view goes the same way as a source that no tap changes.
    (a) => (readOnly.has(a.does.record?.source ?? '') || isNoStep(a, ctx)) && !bad.has(a.id),
  );
  if (waiting.length === 0) return now;
  const ids = new Set(waiting.map((a) => a.id));
  for (const id of ids) report.mended(`actions.${id}`, 'not_yet', null);
  // A form that nobody writes down is no form: it stands as "not yet" with its controls.
  const buttons = new Set(
    now.blocks.flatMap((b) => (b.type === 'button' && ids.has(b.action) ? [b.id] : [])),
  );
  const forms = now.blocks.filter((b) => b.type === 'section' && b.blocks.some((id) => buttons.has(id)));
  const inside = new Set(forms.flatMap((f) => (f.type === 'section' ? f.blocks : [])));
  const closedForms = now.blocks.map((b) => (forms.includes(b) ? notYet(b) : b));
  return withoutActions(without({ ...now, blocks: closedForms }, inside), ids);
}

const isNoStep = ({ does }: Action, { by, steps }: CheckContext): boolean =>
  by === 'bot' && does.step !== undefined && steps?.includes(does.step) !== true;

type Worked = Exclude<Value, string | number>;
const KEYS = ['aside', 'value', 'note', 'change', 'goal'];

function valuesOf(b: Block): Worked[] {
  const own = KEYS.map((k) => (b as unknown as Record<string, unknown>)[k]);
  const ends = b.type === 'list' ? b.rows.flatMap((r) => [r.end, r.endNote]) : [];
  return [...own, ...ends].filter(isWorked);
}

const sourceOf = (v: Worked): string => v.from?.source ?? v.of?.source ?? '';

/** Fills one value that names a source. */
const valueIn =
  (read: Read, report: Report) =>
  (v: Value | undefined, path: string): Value | undefined => {
    const got = isWorked(v) ? read.get(sourceOf(v)) : undefined;
    if (!isWorked(v) || got === undefined || got === null) return v;
    if ('refused' in got) return report.fault(path, 'no_such_source', got.refused) ?? v;
    const rows = got.rows.map(flat);
    const has = `. Its fields: ${[...new Set([...got.holds, ...got.fields])].join(', ')}`;
    if (v.from !== undefined) {
      const { row, field } = v.from;
      const one = row === undefined ? rows[0] : rows.find((r) => textOf(r['id']) === row);
      const found = one?.[field];
      if (found === undefined || found === null || typeof found === 'object')
        return report.fault(path, 'no_such_field', `the source has no such row or field${has}`) ?? v;
      return { ...v, result: found };
    }
    const sum = workOut(v, rows, {});
    if (failed(sum))
      return report.fault(path, sum.fault, `the rows of the source do not hold that${has}`) ?? v;
    return { ...v, ...sum };
  };

/** Fills the values of a block that name a source. */
function withValues(b: Block, read: Read, report: Report): Block {
  if (!valuesOf(b).some((v) => sourceOf(v) !== '')) return b;
  const filled = valueIn(read, report);
  const out: Record<string, unknown> = { ...b };
  for (const key of KEYS)
    if (key in out) out[key] = filled(out[key] as Value | undefined, `blocks.${b.id}.${key}`);
  if (b.type === 'list')
    out['rows'] = b.rows.map((r, i) => ({
      ...r,
      ...(r.end === undefined ? {} : { end: filled(r.end, `blocks.${b.id}.rows[${i}].end`) }),
      ...(r.endNote === undefined ? {} : { endNote: filled(r.endNote, `blocks.${b.id}.rows[${i}].endNote`) }),
    }));
  return out as unknown as Block;
}

const DATE_FIELDS = ['at', 'day', 'date'];
const FRESH = /^(new|add|log|another|record|enter)\b/i;

/** A form that would write a row that is there already changes that row, and says so (rule 8). */
export function withForms(view: View, ctx: CheckContext, report: Report): View {
  let now = view;
  for (const a of view.actions ?? []) {
    const { record } = a.does;
    if (record === undefined || (record.op !== 'add' && record.op !== 'set')) continue;
    const button = now.blocks.find((b) => b.type === 'button' && b.action === a.id);
    const form = now.blocks.find(
      (b) => b.type === 'section' && button !== undefined && b.blocks.includes(button.id),
    );
    const row = rowOf(now, record, ctx);
    if (row === undefined || form?.type !== 'section') continue;
    const id = textOf(row['id']);
    const today = DATE_FIELDS.some(
      (k) => momentOf(row[k])?.day === momentOf(ctx.today)?.day && !isEmpty(row[k]),
    );
    const title = today ? 'Today’s entry' : 'This entry';
    if (record.op === 'set' && record.row === id && !FRESH.test(form.title ?? '') && !FRESH.test(a.label))
      continue;
    const saved: Action = {
      ...a,
      label: 'Save the change',
      does: { record: { ...record, op: 'set', row: id } },
    };
    const fresh = form.action === undefined ? { id: freeId(now, 'another') } : undefined;
    const another: Action[] =
      fresh === undefined
        ? []
        : [
            {
              ...fresh,
              label: 'Add another',
              role: 'quiet',
              does: { local: { op: 'reset', block: form.id, to: 'empty' } },
            },
          ];
    now = report.mended(`blocks.${form.id}`, 'form_of_row', {
      ...now,
      blocks: now.blocks.map((b) =>
        b === form ? { ...form, title, ...(fresh === undefined ? {} : { action: fresh.id }) } : b,
      ),
      actions: [...(now.actions ?? []).map((x) => (x.id === a.id ? saved : x)), ...another],
    });
  }
  return now;
}

type RecordOp = NonNullable<Action['does']['record']>;

/** The row that the form would write once more: of the same day, or with the same value in the field that names it. */
function rowOf(view: View, record: RecordOp, ctx: CheckContext): Row | undefined {
  const source = view.sources?.find((s) => s.id === record.source);
  const shown = view.blocks.filter(
    (b) => b.id === record.block || ((b.type === 'list' || b.type === 'table') && b.source === record.source),
  );
  const read = source === undefined ? null : ctx.rows(source);
  const rows = [
    ...(read !== null && 'rows' in read ? read.rows.map(flat) : []),
    ...shown.flatMap((b) => blockRows(view, b) ?? []),
  ].filter((r) => !isEmpty(r['id']));
  if (record.op === 'set' && record.row !== undefined)
    return rows.find((r) => textOf(r['id']) === record.row);
  const { key } = record;
  if (key === undefined) return undefined;
  const control = record.fields?.[key];
  const held = typeof control === 'string' ? stateOf(view)[control] : undefined;
  if (!isEmpty(held)) return rows.find((r) => same(r[key], held));
  if (!DATE_FIELDS.includes(key)) return undefined;
  return rows.find((r) => momentOf(r[key])?.day === momentOf(ctx.today)?.day);
}

function freeId(view: View, id: string): string {
  const used = (view.actions ?? []).map((a) => a.id);
  let n = 1;
  while (used.includes(n === 1 ? id : `${id}${n}`)) n++;
  return n === 1 ? id : `${id}${n}`;
}
