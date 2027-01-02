import type { Action, Block, FixedNote, JsonObject, LeftOutBlock, View } from '@xinu/proto';
import type { CheckContext } from './check.ts';
import { cutRows } from './cut.ts';
import { nodeOf } from './form.ts';
import { rowsIn } from './one-row.ts';
import { standsOn } from './operands.ts';
import { Report } from './report.ts';
import { blockRows, fold, isWorked, matches, omit, plainOf, stateOf, textOf } from './rows.ts';
import { inWords } from './spoken.ts';
import { cleaned } from './words.ts';

/** What code sets in a view that is right: its lead, its one main act, its notes, and what no app can draw yet. */

/** The kinds that the apps draw today. A new one goes out as its words until its drawing is in. */
export const DRAWN: ReadonlySet<string> = new Set([
  ...[
    'text',
    'stat',
    'chart',
    'list',
    'table',
    'timeline',
    'calendar',
    'media',
    'choice',
    'slider',
    'stepper',
  ],
  ...['map', 'board', 'tree', 'drawing', 'timer'],
  ...['picker', 'field', 'button', 'section', 'columns', 'tabs', 'strip', 'left_out'],
]);

/** Whether what a part says is wrong, or only the way it was written. */
export type LeftOutReason = 'sum' | 'form';

/** The one sentence that the owner reads for a part that is not there. It says nothing of the fault (rule 10). */
export function leftOutText(
  title: string | undefined,
  why: LeftOutBlock['why'],
  bot: string,
  reason: LeftOutReason = 'sum',
): string {
  const plain = title === undefined ? null : cleaned(title, false);
  const named = plain === null || plain.length > 60 ? undefined : plain.trim();
  const what =
    named === undefined || named === ''
      ? 'One part'
      : /^(the|your|my|our|a|an) /i.test(named)
        ? named
        : `“${named}”`;
  if (why === 'not_yet') return `${what} can’t be shown here yet.`;
  if (reason === 'form') return `${what} could not be shown here. Ask ${bot} for it.`;
  return `${what} didn’t add up. ${bot} is checking it.`;
}

/** A view without some of its blocks, and without the layouts that this empties. */
export function without(view: View, ids: ReadonlySet<string>): View {
  let gone = ids;
  for (;;) {
    const left = (list: string[]): string[] => list.filter((id) => !gone.has(id));
    const blocks = view.blocks
      .filter((b) => !gone.has(b.id))
      .map((b): Block => {
        if (b.type === 'section' || b.type === 'columns' || b.type === 'strip')
          return { ...b, blocks: left(b.blocks) };
        if (b.type !== 'tabs') return b;
        return {
          ...b,
          tabs: b.tabs.map((t) => ({ ...t, blocks: left(t.blocks) })).filter((t) => t.blocks.length > 0),
        };
      });
    const empty = blocks.filter(
      (b) => ('blocks' in b && b.blocks.length === 0) || (b.type === 'tabs' && b.tabs.length === 0),
    );
    if (empty.length === 0) {
      const { lead, ...rest } = view;
      return { ...rest, blocks, ...(lead === undefined || gone.has(lead) ? {} : { lead }) };
    }
    gone = new Set([...gone, ...empty.map((b) => b.id)]);
  }
}

/** A view without some of its actions, and without what only led to them. */
export function withoutActions(view: View, ids: ReadonlySet<string>): View {
  const free = <T extends { action?: string }>(o: T): T => {
    if (o.action === undefined || !ids.has(o.action)) return o;
    return omit(o, 'action') as T;
  };
  const buttons = view.blocks.filter((b) => b.type === 'button' && ids.has(b.action)).map((b) => b.id);
  const blocks = view.blocks.map((b): Block => {
    if (b.type === 'button') return b;
    const own = 'action' in b ? free(b) : b;
    if (own.type === 'list') return { ...own, rows: own.rows.map(free) };
    if (own.type === 'table') return { ...own, rows: own.rows.map(free) };
    if (own.type === 'timeline') return { ...own, events: own.events.map(free) };
    if (own.type === 'calendar' && own.events !== undefined) return { ...own, events: own.events.map(free) };
    return own;
  });
  const { actions: all = [], ...rest } = view;
  const actions = all.filter((a) => !ids.has(a.id));
  const now: View = { ...rest, blocks, ...(actions.length === 0 ? {} : { actions }) };
  return buttons.length === 0 || buttons.length === blocks.length ? now : without(now, new Set(buttons));
}

const limitOf = (type: string, key: string): number => {
  const name = {
    list: 'ListBlock',
    table: 'TableBlock',
    timeline: 'TimelineBlock',
    calendar: 'CalendarBlock',
  }[type];
  return (name === undefined ? undefined : nodeOf(name).properties?.[key]?.maxItems) ?? Infinity;
};

/** Cuts what is over a limit, after everything was counted, and says what is not there (R-406, point 3). */
export function cutToLimits(view: View, report: Report): View {
  const used = new Set(namedRows(view));
  const blocks = view.blocks.map((b): Block => {
    if (b.type !== 'list' && b.type !== 'table' && b.type !== 'timeline' && b.type !== 'calendar') return b;
    const key = b.type === 'list' || b.type === 'table' ? 'rows' : 'events';
    const all: readonly object[] =
      (key === 'rows' ? (b as { rows: object[] }).rows : (b as { events?: object[] }).events) ?? [];
    const max = limitOf(b.type, key);
    if (all.length <= max) return b;
    const path = `blocks.${b.id}.${key}`;
    if (used.has(b.id) || (b.type === 'table' && (b.total ?? []).length > 0)) {
      // Cut, its sums would change under a finger.
      report.fault(
        path,
        'too_many',
        `it has ${all.length} rows and may have ${max} while something counts them; ${'source' in b && b.source !== undefined ? 'count them with `of`:{"source"}, or ask the source for fewer: `where`, `since`, `by`' : 'send one row for each group'}`,
      );
      return b;
    }
    const whole = { ...b, [key]: all.map((r) => ({ ...r, group: undefined })) } as unknown as Block;
    const [cut] = cutRows({ ...view, blocks: [whole] }, whole, { limit: max });
    const stand = new Set(cut?.rows ?? []);
    if (stand.size > max) {
      report.fault(path, 'too_many', `it has ${stand.size} rows that may not be cut and may have ${max}`);
      return b;
    }
    const line = [cut?.line, b.more]
      .filter((l) => l !== undefined && l !== null)
      .join('; ')
      .slice(0, 300);
    return report.mended(path, 'cut_rows', {
      ...b,
      [key]: all.filter((_, i) => stand.has(i)),
      more: line,
    });
  });
  const { maxItems: most = Infinity } = nodeOf('View').properties?.['blocks'] ?? {};
  if (blocks.length <= most) return { ...view, blocks };
  // What is never cut has its place first, and the others stand in their order as far as there is room.
  const isHeld = (b: Block): boolean =>
    b.id === view.lead || (b.type === 'text' && b.kind === 'warning') || rowsIn(b).some(isKept);
  const room = most - 1 - blocks.filter(isHeld).length;
  const gone = blocks.filter((b) => !isHeld(b)).slice(Math.max(0, room));
  if (gone.some((b) => used.has(b.id)) || room < 0) {
    report.fault('blocks', 'too_many', `a view has ${blocks.length} blocks and may have ${most}`);
    return { ...view, blocks };
  }
  report.mended('blocks', 'cut_rows', null);
  const names = gone.flatMap((b) => ('title' in b && b.title !== undefined ? [b.title] : [])).slice(0, 3);
  const text = `${gone.length} more parts did not fit${names.length === 0 ? '' : `: ${names.join(', ')}`}.`;
  const cut = without({ ...view, blocks }, new Set(gone.map((b) => b.id)));
  return { ...cut, blocks: [...cut.blocks, { type: 'text', id: 'not_shown', text }] };
}

/** A row that no limit takes away. */
const isKept = (row: JsonObject): boolean => row['keep'] === true || row['state'] === 'not_checked';

/** The blocks that something else counts, draws or stands on. */
function namedRows(view: View): string[] {
  const out: string[] = [];
  JSON.stringify(view, (key: string, v: unknown) => {
    if (isWorked(v)) out.push(...(v.of?.block === undefined ? [] : [v.of.block]), ...standsOn(v));
    if (key === 'rows' && typeof v === 'string') out.push(v);
    return v;
  });
  return out;
}

const PAPER = 'Play money: nothing was bought. Past and paper results. Not a forecast.';
const PAPER_WORDS =
  /\b(on paper|paper (money|trad\w+|picks?|portfolio|results?)|play money|simulated (trad\w+|portfolio|money))\b/i;
const OUTSIDE = 'Made from text that came from outside. Check what matters before you rely on it.';

const FIRST_LEADS = ['stat', 'media', 'map', 'drawing'];
const LEADS = [...FIRST_LEADS, 'chart', 'table', 'list', 'timeline', 'calendar', 'board', 'tree', 'text'];

/** The last hand of code on a view without a fault. */
export function composed(given: View, ctx: CheckContext, report: Report): View {
  let view = ctx.by === 'bot' ? withoutPlainPicks(given, report) : given;
  view = oneMain(view, report);
  const fixed = ctx.by === 'engine' ? view.fixed : fixedNotes(view, ctx, report);
  view = {
    ...omit(view, 'fixed'),
    ...(fixed === undefined || fixed.length === 0 ? {} : { fixed }),
  };
  return { ...view, ...leadOf(view, report) };
}

/**
 * A stored view as the apps get it: each part that they do not draw yet stands in its words, and only one that has none
 * as "not yet" (K90-25). It is stored whole, as
 * other parts may count its rows, and as it is there by itself once it can be drawn.
 */
export function shown(view: View, drawn: ReadonlySet<string> = DRAWN, report = new Report()): View {
  if (view.blocks.every((b) => drawn.has(b.type))) return view;
  const blocks = view.blocks.map((b): Block => {
    if (drawn.has(b.type)) return b;
    const words = inWords(b as unknown as JsonObject);
    if (words !== undefined) return report.mended(`blocks.${b.id}`, 'not_yet', words as unknown as Block);
    const title = 'title' in b ? b.title : 'label' in b ? b.label : undefined;
    return report.mended(`blocks.${b.id}`, 'not_yet', {
      ...{ type: 'left_out', id: b.id, was: b.type, why: 'not_yet' },
      text: leftOutText(title, 'not_yet', ''),
    });
  });
  const now = { ...view, blocks };
  return { ...now, ...leadOf(now, report) };
}

/** Only what a system composes has steps behind it (L41). Elsewhere a tap on one could only be refused, so no app gets it. */
export function withoutSteps(view: View): View {
  if (view.ready !== undefined) return view;
  const steps = (view.actions ?? []).filter((a) => a.does.step !== undefined);
  return steps.length === 0 ? view : withoutActions(view, new Set(steps.map((a) => a.id)));
}

/** Exactly one block leads: the one the bot named where it can, else the first that can. */
function leadOf(view: View, report: Report): { lead?: string } {
  const state = stateOf(view);
  const stands = view.blocks.filter((b) => b.when === undefined || matches(state, b.when, state));
  const can = (b: Block): boolean =>
    (LEADS.includes(b.type) && !(b.type === 'text' && b.kind === 'warning')) ||
    (b.type === 'choice' && b.kind === 'quiz');
  const named = stands.find((b) => b.id === view.lead);
  if (named !== undefined && can(named)) return { lead: named.id };
  const found = stands.find((b) => FIRST_LEADS.includes(b.type)) ?? stands.find(can) ?? stands[0];
  if (view.lead !== undefined) report.mended('lead', 'lead', null);
  return found === undefined ? {} : { lead: found.id };
}

/** How often the view draws an action: beside each row and in each button that names it, else once at the foot. */
const timesDrawn = (view: View, id: string): number =>
  view.blocks.reduce((n, b) => {
    const own = 'action' in b && b.action === id ? 1 : 0;
    return n + own + rowsIn(b).filter((r) => r['action'] === id).length;
  }, 0);

/** One black pill in a whole view, rows included, and only for what changes something of his (rule 15). */
function oneMain(view: View, report: Report): View {
  if (view.actions === undefined) return view;
  let found = false;
  const actions = view.actions.map((a): Action => {
    if (a.role !== 'main') return a;
    const changes = a.does.record !== undefined || a.does.step !== undefined;
    if (changes && !found && timesDrawn(view, a.id) <= 1) {
      found = true;
      return a;
    }
    return report.mended(`actions.${a.id}.role`, 'one_main', { ...a, role: 'soft' });
  });
  return { ...view, actions };
}

function fixedNotes(view: View, ctx: CheckContext, report: Report): FixedNote[] {
  const asked = view.fixed ?? [];
  const kinds = new Set(asked.map((f) => f.kind));
  const texts = view.blocks.flatMap((b) => [
    ...('title' in b ? [b.title] : []),
    ...('label' in b ? [b.label] : []),
    ...(b.type === 'text' ? [b.strong, b.text] : []),
  ]);
  const notes: FixedNote[] = [];
  if (kinds.has('paper') || [view.title, ...texts].some((t) => t !== undefined && PAPER_WORDS.test(t)))
    notes.push({ kind: 'paper', text: PAPER });
  const open = view.blocks.flatMap((b) =>
    (blockRows(view, b) ?? []).flatMap((r) => (r['state'] === 'not_checked' ? [nameOf(b, r)] : [])),
  );
  if (open.length > 0 || kinds.has('not_checked')) {
    const names = [...new Set(open)].filter((n) => n !== '');
    const text =
      names.length === 0 ? 'Not everything here was checked.' : `Not checked: ${names.join(', ')}.`;
    notes.push({ kind: 'not_checked', text: text.slice(0, 600) });
  }
  if (ctx.untrusted) notes.push({ kind: 'untrusted', text: OUTSIDE });
  if (asked.some((f) => f.text !== undefined && !notes.some((n) => n.kind === f.kind && n.text === f.text)))
    report.mended('fixed', 'fixed_note', null);
  return notes;
}

function nameOf(b: Block, row: Record<string, unknown>): string {
  const key = b.type === 'table' ? (b.columns[0]?.key ?? 'title') : 'title';
  return textOf(row[key] as string | undefined)
    .replace(/^not checked:?\s*/i, '')
    .replace(/[.\s]+$/, '');
}

/** An emphasis that nothing explains is drawn plain (rule 6). */
function withoutPlainPicks(view: View, report: Report): View {
  const said = fold(
    view.blocks
      .flatMap((b) => {
        if (b.type === 'text') return [b.strong ?? '', b.text];
        if (b.type !== 'stat') return [];
        return [b.value, b.note].map((v) => textOf(plainOf(v)));
      })
      .join(' '),
  );
  const names = (title: string | undefined): boolean =>
    title !== undefined && title.trim().length > 1 && said.includes(fold(title.trim()));
  const blocks = view.blocks.map((b): Block => {
    if ('means' in b && b.means !== undefined && b.means.trim() !== '') return b;
    const plain = <T extends { pick?: boolean }>(list: T[], title: (r: T) => string | undefined): T[] =>
      list.map((r) => {
        if (r.pick !== true || names(title(r))) return r;
        return omit(r, 'pick') as T;
      });
    const changed = (now: Block): Block =>
      JSON.stringify(now) === JSON.stringify(b) ? b : report.mended(`blocks.${b.id}`, 'plain', now);
    if (b.type === 'list') return changed({ ...b, rows: plain(b.rows, (r) => r.title) });
    if (b.type === 'table') {
      const key = b.columns[0]?.key ?? '';
      return changed({ ...b, rows: plain(b.rows, (r) => textOf(r.cells[key])) });
    }
    if (b.type === 'calendar' && b.events !== undefined)
      return changed({ ...b, events: plain(b.events, (e) => e.title) });
    if (b.type === 'tree') return changed({ ...b, nodes: plain(b.nodes, (n) => n.title) });
    if (b.type === 'drawing') return changed({ ...b, shapes: plain(b.shapes, (s) => s.title) });
    if (b.type === 'board') {
      const lanes = b.lanes.map((l) => ({ ...l, tokens: plain(l.tokens, (t) => t.title) }));
      return changed({ ...b, lanes });
    }
    if (b.type !== 'chart' || b.pick === undefined || b.pick.every(names)) return b;
    return report.mended(`blocks.${b.id}.pick`, 'plain', omit(b, 'pick'));
  });
  return { ...view, blocks };
}
