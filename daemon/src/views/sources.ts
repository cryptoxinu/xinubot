import type { Action, Block, JsonObject, Value, View } from '@xinu/proto';
import type { CheckContext } from './check.ts';
import { leftOutText, without, withoutActions } from './compose.ts';
import { failed, workOut } from './derive.ts';
import { momentOf } from './numbers.ts';
import type { Report } from './report.ts';
import { type Row, blockRows, fold, isEmpty, isWorked, same, stateOf, textOf, omit } from './rows.ts';

/** What a source of the owner holds is taken from there and never from the bot (rules 8 and 9). */

export function withSources(view: View, bad: ReadonlySet<string>, ctx: CheckContext, report: Report): View {
  const read = new Map((view.sources ?? []).map((s) => [s.id, ctx.rows(s)]));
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
  const blocks = view.blocks.map((b): Block => {
    if (valuesOf(b).some((v) => closed.has(v.from?.source ?? v.of?.source ?? ''))) return notYet(b);
    let now = b;
    if ((b.type === 'list' || b.type === 'table') && b.source !== undefined) {
      const rows = read.get(b.source);
      if (rows === null) {
        // Its rows stand as the bot read them. A tick that no lane writes down yet is no tick.
        if (b.rows.length === 0) return notYet(b);
        now = report.mended(
          `blocks.${b.id}.source`,
          'not_yet',
          b.type === 'list' ? omit(b, 'source') : omit(b, 'source'),
        );
      } else if (rows !== undefined) now = fromRows(b, rows, report);
    }
    return withValues(now, read, report);
  });
  const { sources: all = [], ...rest } = view;
  const sources = all.filter((s) => !closed.has(s.id));
  const now: View = { ...rest, blocks, ...(sources.length === 0 ? {} : { sources }) };
  const waiting = (view.actions ?? []).filter(
    // Nothing declares a step of a bot yet (L41), so one that names it goes the same way as a source that nobody holds.
    (a) =>
      (closed.has(a.does.record?.source ?? '') || (ctx.by === 'bot' && a.does.step !== undefined)) &&
      !bad.has(a.id),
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

type Worked = Exclude<Value, string | number>;
const KEYS = ['aside', 'value', 'note', 'change', 'goal'];

function valuesOf(b: Block): Worked[] {
  const own = KEYS.map((k) => (b as unknown as Record<string, unknown>)[k]);
  const ends = b.type === 'list' ? b.rows.flatMap((r) => [r.end, r.endNote]) : [];
  return [...own, ...ends].filter(isWorked);
}

type Read = ReadonlyMap<string, readonly Row[] | null>;

/** Fills the values that name a source. */
function withValues(b: Block, read: Read, report: Report): Block {
  if (!valuesOf(b).some((v) => v.from !== undefined || v.of?.source !== undefined)) return b;
  const filled = (v: unknown, path: string): unknown => {
    if (!isWorked(v)) return v;
    if (v.from !== undefined) {
      const { source, row, field } = v.from;
      const rows = read.get(source) ?? [];
      const found = (row === undefined ? rows[0] : rows.find((r) => textOf(r['id']) === row))?.[field];
      if (found === undefined || found === null || typeof found === 'object')
        return report.fault(path, 'no_such_field', 'the source has no such row or field') ?? v;
      return { ...v, result: found };
    }
    if (v.of?.source === undefined) return v;
    const got = workOut(v, [...(read.get(v.of.source) ?? [])], {});
    if (failed(got)) return report.fault(path, got.fault, 'the rows of the source do not hold that') ?? v;
    return { ...v, ...got };
  };
  const out: Record<string, unknown> = { ...b };
  for (const key of KEYS) if (key in out) out[key] = filled(out[key], `blocks.${b.id}.${key}`);
  if (b.type === 'list')
    out['rows'] = b.rows.map((r, i) => ({
      ...r,
      ...(r.end === undefined ? {} : { end: filled(r.end, `blocks.${b.id}.rows[${i}].end`) }),
      ...(r.endNote === undefined ? {} : { endNote: filled(r.endNote, `blocks.${b.id}.rows[${i}].endNote`) }),
    }));
  return out as unknown as Block;
}

/** The row of the source in the place of the bot's copy, field by field; a row it does not have is not shown. */
function fromRows<B extends Extract<Block, { type: 'list' | 'table' }>>(
  b: B,
  rows: readonly Row[],
  report: Report,
): B {
  const own = b.rows as (JsonObject & { cells?: JsonObject })[];
  const found = own.flatMap((r, i) => {
    const name = textOf(r['title'] ?? Object.values(r.cells ?? {})[0]);
    const row =
      rows.find((x) => textOf(x['id']) === textOf(r['id'])) ??
      rows.find((x) => fold(textOf(x['title'])) === fold(name));
    const path = `blocks.${b.id}.rows[${i}]`;
    if (row === undefined) return report.mended(path, 'from_source', []);
    const taken = (o: JsonObject): JsonObject =>
      Object.fromEntries(
        Object.entries(o).map(([k, v]) => {
          const held = row[k];
          if (held === undefined || k === 'cells' || same(held, v)) return [k, v];
          return [k, report.mended(`${path}.${k}`, 'from_source', held)];
        }),
      );
    const cells = r.cells === undefined ? {} : { cells: taken(r.cells) };
    return [{ ...taken(r), ...cells, ...(row['id'] === undefined ? {} : { id: row['id'] }) }];
  });
  return { ...b, rows: found } as unknown as B;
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
  const rows = [
    ...((source === undefined ? null : ctx.rows(source)) ?? []),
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
