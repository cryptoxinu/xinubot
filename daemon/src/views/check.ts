import type { Action, Block, BlockId, Json, JsonObject, LeftOutBlock, Value, View } from '@xinu/proto';
import { overLimit } from '@xinu/proto/validator';
import { validateView } from '@xinu/proto/validators';
import { checkCopies, lookThrough, questionTotals, questionWords, tellWorked } from './agree.ts';
import { accepted } from './accept.ts';
import { withAge } from './ages.ts';
import { checkChanges, inOrder } from './charts.ts';
import { composed, cutToLimits, leftOutText, shown, without, withoutActions } from './compose.ts';
import { type DeriveFault, derive, isComputed } from './derive.ts';
import { standsOn } from './operands.ts';
import { inOwnTime } from './own-time.ts';
import { KINDS, isObject, nodeOf, readAs } from './form.ts';
import { checkLabels, checkReferences, checkShape } from './joints.ts';
import { withRowIds } from './row-ids.ts';
import { type LeftOut, NO_TITLE, Salvage } from './salvage.ts';
import { checkSliders } from './readers.ts';
import { type Fault, type Mend, Report, type Typed, blockOf, isQuestion } from './report.ts';
import type { SourceAnswer } from './read-sources.ts';
import { isWorked, omit, rowsOf, unfiltered } from './rows.ts';
import { withForms, withSources } from './sources.ts';
import { checkUnits, workedAt } from './sums.ts';
import { withTotalRows } from './total-rows.ts';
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
  /** What a source of the view gave: its rows, why this bot does not get them, or null where no lane has it yet. */
  rows(source: { id: string; name: string }): SourceAnswer;
  /** Whether this is a picture that the conversation of the view shows (R-415). */
  picture(blob: string): boolean;
  /** Of a change: the parts that stand left out, which stay as they are. */
  out?: ReadonlyMap<string, LeftOutBlock>;
  /** The kinds the apps can draw. */
  drawn: ReadonlySet<string>;
  /** The second try: what is at fault is left out instead of sent back. */
  last: boolean;
  /** Of a change: the figures that code worked out before, which are none of the bot's. */
  stood?: ReadonlyMap<string, Json>;
  /** Of a change: the blocks that it leaves alone, as they were drawn. */
  untouched?: ReadonlyMap<string, Block>;
  /** Whether the bot was asked this before, and sent the view as it was. */
  asked?: (question: Fault) => boolean;
  /** The steps that the system behind the view has declared for it (L41). A view of a bot has none. */
  steps?: readonly string[];
}

export interface ViewCheck {
  ok: boolean;
  /** As the apps get it. Absent when the bot has to send it again. */
  view?: View;
  /** As it is stored: with the parts that no app draws yet. */
  whole?: View;
  mended: Mend[];
  /** The figures that the bot typed though code could have worked them out (R-405). */
  typed?: Typed[];
  /** One line about two numbers that may not agree. The view is drawn all the same. */
  look?: string;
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
  /** The stats that went with the part that they stand on. */
  gone: string[];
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

/** So many rounds of taking out what is wrong: each round lets the next checks see what stood behind it. */
const MOST_ROUNDS = 40;

function checkWhole(raw: unknown, ctx: CheckContext): ViewCheck {
  const { sent, report } = acceptedOnce(raw, ctx);
  if (sent === undefined) {
    const nothing: Pass = {
      view: null,
      report,
      kinds: new Map(),
      titles: new Map(),
      lead: undefined,
      gone: [],
    };
    if (!ctx.last) return { ok: false, mended: [], leftOut: [], faults: report.faults, kinds: new Map() };
    return { ...done(plainAnswer(nothing, ctx), [], ['answer'], new Map()), faults: report.faults };
  }
  const { mends } = report;
  const first = pass(sent, ctx, { blocks: new Map(), head: new Set() });
  if (first.report.count === 0 && first.view !== null)
    return done(first.view, [...mends, ...first.report.mends], [], first.kinds, first.report);

  // One fault may hide another. They are found by taking out the first, whether the bot is told or code goes on.
  const salvage = new Salvage(sent, ctx.bot.name);
  const faults = [...first.report.faults];
  let now = first;
  let stands = true;
  for (let i = 0; i < MOST_ROUNDS && stands && !now.report.faults.every(isQuestion); i++) {
    stands = salvage.mend(now.report.faults.filter((f) => !isQuestion(f)));
    if (!stands) break;
    now = pass(structuredClone(salvage.sent), ctx, salvage.out);
    const known = new Set(faults.map((f) => `${f.path} ${f.code}`));
    faults.push(...now.report.faults.filter((f) => !known.has(`${f.path} ${f.code}`) && !salvage.caused(f)));
  }
  const { kinds } = first;
  if (!ctx.last) return { ok: false, mended: [...mends, ...first.report.mends], leftOut: [], faults, kinds };
  if (!stands || now.report.count > 0 || now.view === null)
    return { ...done(plainAnswer(now, ctx), mends, [...now.kinds.keys()], kinds), faults };
  const mended = [...mends, ...now.report.mends];
  return {
    ...done(now.view, mended, [...salvage.out.blocks.keys(), ...now.gone], kinds, now.report),
    faults,
  };
}

/** The view as it was meant: it is read once, and every check looks at that. */
function acceptedOnce(raw: unknown, ctx: CheckContext): { sent: JsonObject | undefined; report: Report } {
  const report = new Report();
  if (overLimit(raw) !== null || Buffer.byteLength(JSON.stringify(raw) ?? '') > MAX_VIEW_BYTES) {
    report.fault('', 'too_big', `a view may have ${MAX_VIEW_BYTES / 1024} KB and few levels`);
    return { sent: undefined, report };
  }
  return { sent: accepted(raw as Json, { id: ctx.id, rev: ctx.rev }, report), report };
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

const done = (
  whole: View,
  mended: Mend[],
  leftOut: string[],
  kinds: ReadonlyMap<string, string>,
  { typedAt: typed, look }: Pick<Report, 'typedAt' | 'look'> = { typedAt: [], look: undefined },
): ViewCheck => ({
  ...{ ok: true, whole, mended, typed, leftOut, faults: [], kinds },
  ...(look === undefined ? {} : { look }),
});

function pass(sent: JsonObject, ctx: CheckContext, out: LeftOut): Pass {
  const report = new Report((f) => ctx.last || ctx.asked?.(f) === true);
  const kinds = new Map<string, string>();
  const titles = new Map<string, string>();
  const whole: Pass = { view: null, report, kinds, titles, lead: undefined, gone: [] };
  const lead = typeof sent['lead'] === 'string' ? sent['lead'] : undefined;
  const blocks = readBlocks(sent, out, ctx, report, kinds, titles);
  const actions = readActions(sent, out, report);
  const head = readHead(sent, report);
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
  const stated = view;
  // Before anything asks on which day an event is, and again for the rows that come from a source.
  view = inOwnTime(view, ctx, report);
  view = checkReferences(view, { blocks: bad, actions: actions.bad }, report);
  view = checkLabels(view, ctx, report);
  checkSliders(view, bad, report);
  view = withPictures(view, ctx, report);
  view = inOwnTime(withSources(view, bad, ctx, report), ctx, report);
  const read = cellsRead(view);
  if (read > MOST_READ) {
    const says = `its figures go through ${read} cells and may go through ${MOST_READ} together; send fewer of them, or fewer rows`;
    report.fault('', 'too_big', says);
    return { ...whole, view, lead };
  }
  if (ctx.by === 'bot') view = inOwnWords(view, report);
  view = withAge(view, ctx, report);
  view = withForms(view, ctx, report);
  if (ctx.by === 'bot') view = withTotalRows(view, report);
  view = inOrder(view, report);
  // A figure may filter by the id of a row: it is worked out with the names that the rows keep.
  view = withRowIds(view, report);
  const derived = derive(view, {}, ctx.today);
  for (const f of derived.faults) explain(f, view, bad, report);
  const { view: known, gone } = withoutUnknown(derived.view, out);
  checkUnits(view, ctx.today, report);
  checkDots(view, derived.view, report);
  view = cutToLimits(known, report);
  checkShape(view, report);
  if (ctx.by === 'bot') {
    tellWorked(stated, view, ctx.stood ?? new Map(), report);
    questionTotals(view, report);
    questionWords(view, report);
    checkChanges(view, report);
    // There is one line to look at: a total is worth more than two rows of one name.
    lookThrough(view, ctx.today, report);
    checkCopies(view, report);
  }
  const leads = view.lead ?? composed(view, ctx, new Report()).lead;
  if (report.count > 0) return { view, report, kinds, titles, lead: leads, gone };
  view = composed(view, ctx, report);
  if (!validateView(view)) {
    const [f] = validateView.faults;
    report.fault('', 'not_checkable', `the view does not fit its schema (${f?.rule ?? 'unknown'})`);
  }
  return { view, report, kinds, titles, lead: view.lead, gone };
}

/** So much may the figures of a view read together. A full table under forty figures reads a fifth of it. */
const MOST_READ = 500_000;

/**
 * How many cells all figures of a view go through: each reads its rows anew, on the host and at every tap in the app. A
 * view of a few KB could otherwise hold thousands of them over one long table.
 */
function cellsRead(view: View): number {
  const cellsOf = (b: Block): number =>
    (rowsOf({ ...view, blocks: [unfiltered(b)] }, b.id) ?? []).reduce((n, r) => n + Object.keys(r).length, 0);
  const own = new Map(view.blocks.map((b) => [b.id, cellsOf(b)]));
  // A calendar and a chart that are drawn from rows have those of the other block.
  const sizes = new Map(
    view.blocks.map((b) => {
      const from = b.type === 'calendar' || b.type === 'chart' ? b.rows : undefined;
      return [b.id, (own.get(b.id) ?? 0) + (from === undefined ? 0 : (own.get(from) ?? 0))];
    }),
  );
  const over = [...workedAt(view)].flatMap(({ value }) => [value.of?.block ?? '', ...standsOn(value)]);
  const inside = view.blocks.flatMap((b) =>
    b.type === 'table' ? [...(b.total ?? []), ...b.columns.filter(isComputed)].map(() => b.id) : [],
  );
  return [...over, ...inside].reduce((n, id) => n + (sizes.get(id) ?? 0), 0);
}

/** A stat over a part that was left out has nothing to say, and goes with it. */
function withoutUnknown(view: View, out: LeftOut): { view: View; gone: string[] } {
  const gone = new Set(out.blocks.keys());
  const stats = view.blocks.filter((b) => b.type === 'stat');
  const rests = (v: Value): boolean =>
    isWorked(v) &&
    v.result === undefined &&
    [v.of?.block, ...standsOn(v)].some((x) => x !== undefined && gone.has(x));
  for (let before = -1; before !== gone.size;) {
    before = gone.size;
    for (const b of stats) if (rests(b.value)) gone.add(b.id);
  }
  const own = stats.flatMap((b) => (gone.has(b.id) ? [b.id] : []));
  const left = view.blocks.length - own.length;
  return own.length === 0 || left === 0
    ? { view, gone: [] }
    : { view: without(view, new Set(own)), gone: own };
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

/** A dot that the bot set on a day without a row is gone, which the record says; a shade needs a field that rows have. */
function checkDots(sent: View, now: View, report: Report): void {
  for (const [i, b] of sent.blocks.entries()) {
    const after = now.blocks[i];
    if (b.type !== 'calendar' || after?.type !== 'calendar') continue;
    if (b.field !== undefined && (after.marks ?? []).length > 0 && (after.values ?? []).length === 0)
      report.fault(
        `blocks.${b.id}.field`,
        'no_such_field',
        `no row of ${JSON.stringify(b.rows ?? '')} has an amount in ${JSON.stringify(b.field)}`,
      );
    if (b.marks !== undefined && [...b.marks].sort().join() !== (after.marks ?? []).join())
      report.mended(`blocks.${b.id}.marks`, 'marks', null);
  }
}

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
    const own = out.blocks.get(id);
    if (type === 'left_out' && own !== undefined) {
      good.push(own);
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
function readHead(sent: JsonObject, report: Report): JsonObject | undefined {
  const node = nodeOf('View');
  const own = <T>(o: Record<string, T>): Record<string, T> =>
    Object.fromEntries(Object.entries(o).filter(([k]) => !BODY.includes(k)));
  const head: JsonObject = own(sent);
  const required = (node.required ?? []).filter((k) => !BODY.includes(k));
  return readAs({ ...node, properties: own(node.properties ?? {}), required }, head, '', report) as
    JsonObject | undefined;
}

const SAYS: Record<DeriveFault, string> = {
  no_such_rows:
    'it names a block that has no rows; `of` is the id of a list, table, timeline, calendar or chart',
  no_such_field: 'no row has that field; `of.field` is a cell of the rows',
  no_such_value:
    'each side is a number, an amount such as "1200 EUR", a date, the id of a stat, slider, stepper or picker, a cell as "block.row.field", or a rule such as {"rule":"sum","of":"block.field"}',
  unclear_number:
    'a cell is no one number: "1.450" may be 1450 or 1.45, and "2 x 30" is two; put the bare number, 1450, and the rest into a cell of its own',
  too_large: 'a number may have a size of up to 1,000,000,000,000,000',
  no_dates:
    'code cannot tell which came first; give each row `at`, or each point of `x`, as a date: 2027-03-11 or 2027-03',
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
  const field = isWorked(value) ? value.of?.field : undefined;
  const named = f.code === 'no_such_field' && field !== undefined;
  const says = named
    ? `no row has ${JSON.stringify(field)}; \`of.field\` is a cell of the rows`
    : SAYS[f.code];
  report.fault(path, f.code, says + has);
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

/** Where the lead itself, or the whole, is at fault: one plain sentence, and a table or a list that is whole. */
function plainAnswer(now: Pass, ctx: CheckContext): View {
  const said = now.view?.title;
  const title = said === undefined || withoutCodeTalk(said) !== said ? NO_TITLE : said;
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
    const sent = { v: 1, id: ctx.id, rev: ctx.rev, title, blocks: [text, ...extra] } as unknown as JsonObject;
    const again = pass(sent, { ...ctx, by: 'engine' }, none);
    if (again.report.count === 0 && again.view !== null)
      return composed(again.view, { ...ctx, by }, new Report());
  }
  const alone = { v: 1, id: ctx.id, rev: ctx.rev, title, asOf: ctx.now, blocks: [text] } as View;
  return composed(alone, ctx, new Report());
}
