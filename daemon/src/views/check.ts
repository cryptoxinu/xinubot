import type { Action, Block, BlockId, Json, JsonObject, LeftOutBlock, Value, View } from '@xinu/proto';
import { overLimit } from '@xinu/proto/validator';
import { validateView } from '@xinu/proto/validators';
import { Agreement, checkCopies, checkShares, countedByCode, withRange, withoutTotalRows } from './agree.ts';
import { accepted } from './accept.ts';
import { withAge } from './ages.ts';
import { checkChanges, inOrder } from './charts.ts';
import { composed, cutToLimits, leftOutText, shown, without, withoutActions } from './compose.ts';
import { type DeriveFault, derive } from './derive.ts';
import { standsOn } from './operands.ts';
import { KINDS, isObject, nodeOf, readAs } from './form.ts';
import { checkLabels, checkReferences, checkShape } from './joints.ts';
import { checkSliders } from './readers.ts';
import { type Fault, type Mend, Report, blockOf } from './report.ts';
import { type Row, isWorked, omit } from './rows.ts';
import { withForms, withSources } from './sources.ts';
import { checkUnits } from './sums.ts';
import { withoutCodeTalk } from './words.ts';

export interface CheckContext {
  id: string;
  rev: number;
  /** Who made the view, and the name his sentences use. */
  bot: { id: string; name: string };
  by: 'bot' | 'engine';
  /** The time the view was made, and the day it is where the owner is. */
  now: number;
  today: string;
  /** The name of the time zone that the owner is in. */
  zone: string;
  /** Made in a run that read outside text. */
  untrusted: boolean;
  /** The rows of a source, or null where no lane has registered it. */
  rows(source: { name: string; query?: JsonObject | undefined }): readonly Row[] | null;
  /** Whether this is a picture that the conversation of the view shows (R-415). */
  picture(blob: string): boolean;
  /** Of a change: the parts that stand left out, which stay as they are. */
  out?: ReadonlyMap<string, LeftOutBlock>;
  /** The kinds the apps can draw. */
  drawn: ReadonlySet<string>;
  /** The second try: what is at fault is left out instead of sent back. */
  last: boolean;
}

export interface ViewCheck {
  ok: boolean;
  /** As the apps get it. Absent when the bot has to send it again. */
  view?: View;
  /** As it is stored: with the parts that no app draws yet. */
  whole?: View;
  mended: Mend[];
  /** Where the bot typed what code could have worked out. It is right, and stands. */
  typed?: string[];
  leftOut: BlockId[];
  /** For the bot and the record of the run, never for a screen. */
  faults: Fault[];
  /** The kind of each block at fault. */
  kinds: ReadonlyMap<string, string>;
}

export const MAX_VIEW_BYTES = 256 * 1024;

interface Pass {
  view: View | null;
  report: Report;
  kinds: Map<string, string>;
  titles: Map<string, string>;
  lead: string | undefined;
}

/** A view is stored and drawn only as this gives it back, never as it was sent (rules 1 to 10). */
export function checkView(raw: unknown, ctx: CheckContext): ViewCheck {
  const found = checkWhole(raw, ctx);
  if (found.whole === undefined) return found;
  const report = new Report();
  const view = shown(found.whole, ctx.drawn, report);
  const gone = view.blocks.filter((b) => b.type === 'left_out').map((b) => b.id);
  return {
    ...{ ...found, view, mended: [...found.mended, ...report.mends] },
    leftOut: [...new Set([...found.leftOut, ...gone])],
  };
}

function checkWhole(raw: unknown, ctx: CheckContext): ViewCheck {
  const first = pass(raw, ctx, { blocks: new Map(), head: new Set() });
  const { faults } = first.report;
  if (faults.length === 0 && first.view !== null)
    return done(first.view, first.report.mends, [], first.kinds, first.report.typedAt);
  if (!ctx.last) return { ok: false, mended: first.report.mends, leftOut: [], faults, kinds: first.kinds };

  // Leaving one part out may take the rows from another, so it is done until nothing is at fault.
  const out: LeftOut = { blocks: new Map(), head: new Set() };
  let now = first;
  while (now.report.faults.length > 0) {
    const paths = now.report.faults.map((f) => f.path);
    const blocks = paths.flatMap((p) => blockOf(p) ?? []).filter((id) => !out.blocks.has(id));
    const head = paths.filter((p) => blockOf(p) === null).map(headOf);
    const fresh = blocks.length > 0 || head.some((h) => !out.head.has(h));
    if (!fresh || head.includes('') || head.includes('blocks') || blocks.includes(now.lead ?? '')) {
      const view = plainAnswer(now, ctx);
      return { ...done(view, first.report.mends, [...now.kinds.keys()], first.kinds, []), faults };
    }
    for (const h of head) out.head.add(h);
    for (const id of blocks)
      out.blocks.set(id, {
        ...{ type: 'left_out', id, was: wasOf(now, id), why: 'fault' },
        text: leftOutText(titleAt(now, id), 'fault', ctx.bot.name),
      });
    now = pass(raw, ctx, out);
  }
  if (now.view === null) throw new Error('a view without a fault has a body');
  return {
    ...done(now.view, now.report.mends, [...out.blocks.keys()], first.kinds, now.report.typedAt),
    faults,
  };
}

/** A kind that there is, and never whatever stood in its place. */
const wasOf = (p: Pass, id: string): string => {
  const kind = p.kinds.get(id) ?? '';
  return KINDS.has(kind) ? kind : 'part';
};

/** The title of a block at fault, unless the title is the fault. */
const titleAt = (p: Pass, id: string): string | undefined =>
  p.report.faults.some((f) => f.path === `blocks.${id}.title` || f.path === `blocks.${id}.label`)
    ? undefined
    : p.titles.get(id);

/** What a second try goes without: blocks by id, and fields and actions of the view itself. */
interface LeftOut {
  blocks: Map<string, LeftOutBlock>;
  head: Set<string>;
}
/** "actions.pay.label" is the action, "sources[0].name" the field `sources`. */
const headOf = (path: string): string =>
  /^actions\.[^.[]+/.exec(path)?.[0] ?? /^[^.[]*/.exec(path)?.[0] ?? '';

const done = (
  whole: View,
  mended: Mend[],
  leftOut: string[],
  kinds: ReadonlyMap<string, string>,
  typed: string[],
): ViewCheck => ({ ok: true, whole, mended, typed, leftOut, faults: [], kinds });

function pass(raw: unknown, ctx: CheckContext, out: LeftOut): Pass {
  const report = new Report();
  const kinds = new Map<string, string>();
  const titles = new Map<string, string>();
  const whole: Pass = { view: null, report, kinds, titles, lead: undefined };
  if (overLimit(raw) !== null || Buffer.byteLength(JSON.stringify(raw) ?? '') > MAX_VIEW_BYTES) {
    report.fault('', 'too_big', `a view may have ${MAX_VIEW_BYTES / 1024} KB and few levels`);
    return whole;
  }
  const sent = accepted(raw as Json, { id: ctx.id, rev: ctx.rev }, report);
  if (sent === undefined) return whole;
  const lead = typeof sent['lead'] === 'string' ? sent['lead'] : undefined;
  const blocks = readBlocks(sent, out, ctx, report, kinds, titles);
  const actions = readActions(sent, out, report);
  const head = readHead(sent, out, report);
  if (blocks === undefined) return { ...whole, lead };

  const bad = new Set([...kinds.keys()].filter((id) => !blocks.good.some((b) => b.id === id)));
  let view = {
    ...(head ?? { v: 1, id: ctx.id, rev: ctx.rev, title: NO_TITLE }),
    ...{ blocks: blocks.good, asOf: ctx.now },
    ...(lead === undefined ? {} : { lead }),
    ...(actions.good.length === 0 ? {} : { actions: actions.good }),
  } as View;
  if (blocks.gone.size > 0) view = without(view, blocks.gone);
  if (actions.gone.size > 0) view = withoutActions(view, actions.gone);
  view = checkReferences(view, { blocks: bad, actions: actions.bad }, report);
  view = checkLabels(view, ctx, report);
  checkSliders(view, bad, report);
  view = withPictures(view, ctx, report);
  view = withSources(view, bad, ctx, report);
  if (ctx.by === 'bot') view = inOwnWords(view, report);
  view = withAge(view, ctx, report);
  view = withForms(view, ctx, report);
  view = withoutTotalRows(view, report);
  view = inOrder(view, report);
  view = countedByCode(view, report);
  const derived = derive(view, {}, ctx.today);
  for (const f of derived.faults) explain(f, view, bad, report);
  checkUnits(view, ctx.today, report);
  noteMarks(view, derived.view, report);
  view = cutToLimits(derived.view, report);
  checkShape(view, report);
  if (ctx.by === 'bot') {
    view = agreed(view, report);
    checkShares(view, report);
    checkCopies(view, report);
    checkChanges(view, report);
  }
  const leads = view.lead ?? composed(view, ctx, new Report()).lead;
  if (report.count > 0) return { view, report, kinds, titles, lead: leads };
  view = composed(view, ctx, report);
  if (!validateView(view)) {
    const [f] = validateView.faults;
    report.fault('', 'not_checkable', `the view does not fit its schema (${f?.rule ?? 'unknown'})`);
  }
  return { view, report, kinds, titles, lead: view.lead };
}

/** A picture is one that this conversation shows already, by its bytes and never by an address (R-415, point 5). */
function withPictures(view: View, ctx: CheckContext, report: Report): View {
  const blocks = view.blocks.map((b): Block => {
    if (b.type === 'media')
      for (const [i, p] of b.pictures.entries())
        if (!ctx.picture(p.blob))
          report.fault(
            `blocks.${b.id}.pictures[${i}].blob`,
            'no_such_file',
            'this conversation shows no picture with that id; send the picture as a file first, or leave it out',
          );
    if (b.type !== 'list') return b;
    // A row says what it says without its picture.
    const rows = b.rows.map((r, i) =>
      r.picture === undefined || ctx.picture(r.picture)
        ? r
        : report.mended(`blocks.${b.id}.rows[${i}].picture`, 'no_picture', omit(r, 'picture')),
    );
    return { ...b, rows };
  });
  return { ...view, blocks };
}

/** A dot that the bot set on a day without a row is gone, and that is said in the record. */
function noteMarks(sent: View, now: View, report: Report): void {
  for (const [i, b] of sent.blocks.entries()) {
    const after = now.blocks[i];
    if (b.type !== 'calendar' || after?.type !== 'calendar' || b.marks === undefined) continue;
    if ([...b.marks].sort().join() !== (after.marks ?? []).join())
      report.mended(`blocks.${b.id}.marks`, 'marks', null);
  }
}

const NO_TITLE = 'An answer';

/** Reads each block by itself, so that one at fault leaves the others whole. */
function readBlocks(
  sent: JsonObject,
  out: LeftOut,
  ctx: CheckContext,
  report: Report,
  kinds: Map<string, string>,
  titles: Map<string, string>,
): { good: Block[]; gone: Set<string> } | undefined {
  const { blocks } = sent;
  if (!Array.isArray(blocks) || blocks.length === 0)
    return report.fault('blocks', 'missing', 'a view needs `blocks`: a list with at least one block');
  const gone = new Set<string>();
  const good: Block[] = [];
  for (const [i, b] of blocks.entries()) {
    const id = isObject(b) && typeof b['id'] === 'string' ? b['id'] : `part${i + 1}`;
    const path = `blocks.${id}`;
    const type = isObject(b) && typeof b['type'] === 'string' ? b['type'] : 'part';
    const stands = type === 'left_out' ? ctx.out?.get(id) : undefined;
    if (stands !== undefined) {
      good.push(stands);
      continue;
    }
    if (type === 'left_out' && ctx.by === 'bot') {
      // What was left out, and why, is for code to say.
      report.mended(path, 'fault_talk', null);
      gone.add(id);
      continue;
    }
    if (kinds.has(id)) report.fault(`${path}.id`, 'same_id', `two blocks have the id ${JSON.stringify(id)}`);
    kinds.set(id, type);
    const title = isObject(b) ? (b['title'] ?? b['label']) : undefined;
    if (typeof title === 'string') titles.set(id, title);
    const read =
      out.blocks.get(id) ?? (readAs({ $ref: '#/$defs/Block' }, b, path, report) as Block | undefined);
    if (read !== undefined && !good.some((g) => g.id === id)) good.push(read);
  }
  if (good.length === 0 && gone.size === blocks.length)
    return report.fault('blocks', 'missing', 'a view needs at least one block of its own');
  return { good, gone };
}

function readActions(
  sent: JsonObject,
  out: LeftOut,
  report: Report,
): { good: Action[]; bad: Set<string>; gone: Set<string> } {
  const found = { good: [] as Action[], bad: new Set<string>(), gone: new Set<string>() };
  const { actions } = sent;
  if (actions === undefined || actions === null) return found;
  if (!Array.isArray(actions)) {
    report.fault('actions', 'wrong_type', '`actions` is a list');
    return found;
  }
  for (const [i, a] of actions.entries()) {
    const id = isObject(a) && typeof a['id'] === 'string' ? a['id'] : `action${i + 1}`;
    if (out.head.has(`actions.${id}`) || out.head.has('actions')) {
      found.gone.add(id);
      continue;
    }
    const read = readAs({ $ref: '#/$defs/Action' }, a, `actions.${id}`, report) as Action | undefined;
    if (read === undefined) found.bad.add(id);
    else if (found.good.some((g) => g.id === id))
      report.fault(`actions.${id}`, 'same_id', `two actions have the id ${JSON.stringify(id)}`);
    else found.good.push(read);
  }
  const { maxItems = Infinity } = nodeOf('View').properties?.['actions'] ?? {};
  if (found.good.length > maxItems)
    report.fault('actions', 'too_many', `a view may have ${maxItems} actions`);
  return found;
}

const BODY = ['blocks', 'lead', 'actions'];

/** The view without its blocks and actions. */
function readHead(sent: JsonObject, out: LeftOut, report: Report): JsonObject | undefined {
  const node = nodeOf('View');
  const own = <T>(o: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !BODY.includes(k)));
  const head: JsonObject = Object.fromEntries(
    Object.entries(own(sent)).filter(([k]) => k === 'title' || !out.head.has(k)),
  );
  if (out.head.has('title')) head['title'] = withoutNumbers(head['title']);
  const required = (node.required ?? []).filter((k) => !BODY.includes(k));
  return readAs({ ...node, properties: own(node.properties ?? {}), required }, head, '', report) as
    JsonObject | undefined;
}

/** "Four heat pumps" is "Heat pumps" when four is not what the rows make. */
function withoutNumbers(title: Json | undefined): string {
  if (typeof title !== 'string' || withoutCodeTalk(title) !== title) return NO_TITLE;
  const rest = title
    .replace(
      /(?<![\p{L}\p{N}])(\d[\d.,]*\s?%?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?![\p{L}\p{N}])/giu,
      '',
    )
    .replace(/\s+/g, ' ')
    .trim();
  return rest.length < 3 ? NO_TITLE : rest.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}

const SAYS: Record<DeriveFault, string> = {
  no_such_rows:
    'it names a block that has no rows; `of` is the id of a list, table, timeline, calendar or chart',
  no_such_field: 'no row has that field; `of.field` is a cell of the rows',
  no_such_value:
    'each side is a number, an amount such as "1200 EUR", a date, the id of a stat, slider, stepper or picker, a cell as "block.row.field", or a rule such as {"rule":"sum","of":"block.field"}',
  unclear_number: '"1.450" may be 1450 or 1.45; send the bare number, 1450',
  no_dates: 'code cannot tell which row came first; give each row `at` with its date, 2027-03-11',
  no_numbers: 'the field holds no numbers in those rows; put the bare number into the cells',
  mixed_units: 'the rows have two units; count each unit by itself with `where`',
  mixed_zones: 'some times have a zone and some have none; write them all the same way',
  going_round: 'a value stands on itself',
};

function explain(
  f: { path: string; code: DeriveFault },
  view: View,
  bad: ReadonlySet<string>,
  report: Report,
): void {
  const [, at, rest = ''] = /^blocks\[(\d+)\](.*)$/.exec(f.path) ?? [];
  const block = at === undefined ? undefined : view.blocks[Number(at)];
  // The foot of a table is written by code: what it cannot add up is named in `total`.
  const own = rest.replace(/^\.foot\[\d+\]\.of$/, '.total');
  const path = block === undefined ? f.path : `blocks.${block.id}${own}`;
  const [, key = '', side] = /^(.*)\.(of|a|b)$/.exec(rest.replace(/^\./, '')) ?? [];
  const value = side === undefined || own === '.total' ? undefined : valueAt(view, block, key);
  const id = isWorked(value) ? value.of?.block : undefined;
  // That a side is missing is said already.
  if (isWorked(value) && (side === 'a' || side === 'b') && value[side] === undefined) return;
  // The rows it counts are at fault themselves, and that is said there.
  if (isWorked(value) && [id, ...standsOn(value)].some((x) => x !== undefined && bad.has(x))) return;
  const from = view.blocks.find((b) => b.id === id);
  const fields = from === undefined ? [] : fieldsOf(from);
  const has = f.code === 'no_such_field' && fields.length > 0 ? `: ${fields.join(', ')}` : '';
  report.fault(path, f.code, SAYS[f.code] + has);
}

function valueAt(view: View, block: Block | undefined, path: string): Value | undefined {
  let v: unknown = block ?? view;
  for (const key of (block === undefined ? 'aside' : path).split(/[.[\]]+/).filter((k) => k !== ''))
    v = typeof v === 'object' && v !== null ? (v as Record<string, unknown>)[key] : undefined;
  return v as Value | undefined;
}

function fieldsOf(b: Block): string[] {
  const rows = 'rows' in b && Array.isArray(b.rows) ? b.rows : [];
  return [...new Set(rows.flatMap((r) => Object.keys(r.cells ?? {})))].slice(0, 12);
}

/** Takes out what only code may say: that a part of the view is at fault (rule 10). */
function inOwnWords(view: View, report: Report): View {
  const gone = new Set<string>();
  /** The same object with the texts under these names cleaned, or itself where nothing had to go. */
  const cleaned = <T extends object>(o: T, keys: readonly string[], path: string): T => {
    const out = { ...o } as Record<string, unknown>;
    let same = true;
    for (const key of keys) {
      const v = out[key];
      const own = typeof v === 'string' ? withoutCodeTalk(v) : v;
      if (own === v) continue;
      report.mended(`${path}.${key}`, 'fault_talk', (same = false));
      if (own === '') delete out[key];
      else out[key] = own;
    }
    return same ? o : (out as T);
  };
  const blocks = view.blocks.map((b): Block => {
    const path = `blocks.${b.id}`;
    if (b.type === 'text') {
      const said = [b.strong ?? '', b.text].join('\n');
      if (withoutCodeTalk(said) === said) return b;
      const own = cleaned(b, ['strong'], path);
      const text = withoutCodeTalk(b.text);
      if (text !== b.text) report.mended(`${path}.text`, 'fault_talk', null);
      if (text !== '') return { ...own, text };
      if (own.strong === undefined) gone.add(b.id);
      return { ...omit(own, 'strong'), text: own.strong ?? b.text };
    }
    const own = cleaned(b, ['aside', 'note', 'more', 'means'], path);
    if (own.type !== 'list') return own;
    const rows = own.rows.map((r, i) => cleaned(r, ['detail', 'endNote'], `${path}.rows[${i}]`));
    return { ...own, rows };
  });
  const own = cleaned(view, ['aside'], '');
  const now = { ...own, blocks };
  return gone.size === 0 || gone.size === blocks.length ? now : without(now, gone);
}

/** Holds each text of a view against what its rows make. */
function agreed(view: View, report: Report): View {
  const rows = new Agreement(view);
  const say = <T>(v: T, path: string): T =>
    typeof v === 'string' ? (rows.text(withRange(v, view, path, report), path, report) as T) : v;
  const blocks = view.blocks.map((b): Block => {
    if (b.type === 'stat') rows.stat(b.id, `blocks.${b.id}.value`, report);
    const out: Record<string, unknown> = { ...b };
    const keys = b.type === 'text' ? ['strong', 'text'] : ['title', 'aside', 'label', 'note', 'means'];
    for (const key of keys) if (key in out) out[key] = say(out[key], `blocks.${b.id}.${key}`);
    return out as unknown as Block;
  });
  const title = say(view.title, 'title');
  return { ...view, title, blocks, ...(view.aside === undefined ? {} : { aside: say(view.aside, 'aside') }) };
}

/** Where the lead itself, or the whole, is at fault: one plain sentence, and a table or a list that is whole. */
function plainAnswer(now: Pass, ctx: CheckContext): View {
  const title = withoutNumbers(now.view?.title);
  const faulty = new Set(now.report.faults.map((f) => blockOf(f.path)));
  const lead = now.lead === undefined ? undefined : titleAt(now, now.lead);
  // The words of code stand in a block of code, so that a later change does not take them for the bot's.
  const text: Block = {
    ...{ type: 'left_out', id: 'answer', was: wasOf(now, now.lead ?? ''), why: 'fault' },
    text: leftOutText(lead, 'fault', ctx.bot.name),
  };
  const table = now.view?.blocks.find(
    (b) => (b.type === 'table' || b.type === 'list') && !faulty.has(b.id) && b.id !== 'answer',
  );
  const { by } = ctx;
  for (const extra of table === undefined ? [] : [[table]]) {
    const none: LeftOut = { blocks: new Map(), head: new Set() };
    const again = pass({ title, blocks: [text, ...extra] }, { ...ctx, by: 'engine' }, none);
    if (again.report.count === 0 && again.view !== null)
      return composed(again.view, { ...ctx, by }, new Report());
  }
  const alone = { v: 1, id: ctx.id, rev: ctx.rev, title, asOf: ctx.now, blocks: [text] } as View;
  return composed(alone, ctx, new Report());
}
