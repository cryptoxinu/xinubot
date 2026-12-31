import type { JsonObject, Labels, SystemPage, View } from '@xinu/proto';
import { type Audience, audienceOfThreads } from '../engine/automation-visibility.ts';
import type { Reader } from '../engine/rows.ts';
import { dayOf, ownerZone } from '../engine/zone.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { checkView } from '../views/check.ts';
import { DRAWN, without, withoutActions } from '../views/compose.ts';
import { filesOf } from '../views/pictures.ts';
import type { Composed, ReadyView, StepTap, Which } from '../views/ready.ts';
import { omit } from '../views/rows.ts';
import { answered } from '../views/source-query.ts';
import type { Cell, Read, Refused, ViewSource } from '../views/source-registry.ts';
import { controlsOf } from '../views/state.ts';
import { audienceOf, isHeard, isVersionHeard } from './audience.ts';
import { bookView } from './book.ts';
import { healthOf } from './health.ts';
import { keptOf } from './kept.ts';
import type { PagePlan, System } from './manifest.ts';
import { type StoredPage, findPage } from './page-rows.ts';
import { NO_ID, OURS } from './pages.ts';
import type { SystemParts } from './parts.ts';
import type { FormInput } from './result.ts';
import {
  type Stored,
  type SystemId,
  type Version,
  findSystem,
  findVersion,
  ledgerOf,
  runsWhere,
  systemsWhere,
} from './rows.ts';
import { bookLine, drawnLine, reasonWords } from './words.ts';

/** The ready view of the kit that is a page of a system, and the source with the rows that a step kept. */
export const SYSTEM_VIEW = 'system';

/** Which page a view shows. `draft`: as it was tried, before anybody kept that version. */
export interface PageQuery {
  system: string;
  page: string;
  digest: string;
  draft?: boolean;
}
export const pageQuery = (view: Pick<View, 'sources'>): PageQuery | null => {
  const query = view.sources?.find((s) => s.name === SYSTEM_VIEW)?.query as Partial<PageQuery> | undefined;
  return typeof query?.system === 'string' && typeof query.page === 'string'
    ? { digest: '', ...query, system: query.system, page: query.page }
    : null;
};
/** A form that was sent, or a button that was tapped. */
export interface Entry extends SystemId {
  page: string;
  /** The id of the action. */
  form: string;
  digest: string;
  /** What stood in the controls, read by the kinds of their blocks. */
  values: JsonObject;
  row?: string;
  clientOpId: string;
}
interface ShownParts {
  p: Pick<SystemParts, 'clock' | 'jobs'>;
  /** Starts a step now, once for this key, and says how that was taken. */
  start: (t: Tx, id: SystemId, step: string, key: string, form?: FormInput) => string;
}

export class ShownPages {
  readonly #o: ShownParts;
  constructor(o: ShownParts) {
    this.#o = o;
  }

  readonly ready: ReadyView = {
    make: (r, at) => this.#make(r, at),
    // The source of each page says it already, and it knows of which system.
    touches: () => false,
    tap: (t, tap) => this.#tap(t, tap),
  };

  #make(r: Reader, { bot, space, threadId, asked, whole }: Which): Composed {
    const there = audienceOfThreads(r, [threadId]);
    const stands = whole === undefined ? null : pageQuery(whole);
    const q = stands ?? this.#askedFor(r, { bot, space, there }, asked ?? {});
    if ('none' in q) return q;
    const id = { bot, slug: q.system };
    const s = heardBy(r, there, findSystem(r, id));
    const now = this.pageOf(r, { ...id, space }, q, there);
    if (now !== null) return now;
    const last = whole ?? { title: 'Page', blocks: [] };
    const why =
      s?.space !== space
        ? q.draft === true
          ? 'This draft is not there any more.'
          : 'This system is not there any more.'
        : findVersion(r, id, s.digest)?.draft.system.pages?.some((x) => x.name === q.page) === true
          ? 'The version that runs now has not drawn this page yet.'
          : 'The version that runs now has no such page.';
    return {
      ...(whole === undefined ? { none: why } : {}),
      view: composed(last, { top: why, query: q, isOn: false, isWarning: true }),
      ...{ pictures: filesOf(last as View), steps: [] },
      ...(whole?.asOf === undefined ? {} : { asOf: whole.asOf }),
    };
  }

  /** What a bot asks for: it may leave out the name where there is one system with a page. */
  #askedFor(
    r: Reader,
    { bot, space, there }: { bot: string; space: string; there: Audience },
    asked: JsonObject,
  ): PageQuery | (Composed & { none: string }) {
    const { system, page } = asked;
    const none = (why: string): Composed & { none: string } => ({
      none: why,
      view: { title: 'Page', blocks: [{ type: 'text', id: 'none', text: 'There is no such page.' }] },
    });
    const own = systemsWhere(r, "bot = ? AND space = ? AND state <> 'removed'", [bot, space]);
    const all = own.flatMap((s) => {
      if (!isHeard(r, there, s)) return [];
      const pages = findVersion(r, s, s.digest)?.draft.system.pages ?? [];
      return pages.length > 0 && (system === undefined || system === s.slug) ? [{ s, pages }] : [];
    });
    const [one, more] = all;
    if (one === undefined)
      return none('you have no such system with a page. `system` `list` names those that run');
    if (more !== undefined) return none(`name one with "system": ${all.map(({ s }) => s.slug).join(', ')}`);
    const { s, pages } = one;
    const plan = page === undefined ? pages[0] : pages.find((x) => x.name === page);
    return plan === undefined
      ? none(`it has these pages: ${pages.map((x) => x.name).join(', ')}`)
      : { system: s.slug, page: plan.name, digest: s.digest };
  }

  /**
   * A page as it stands now, for those who read along there. Null: this version has not drawn it, or there is no such
   * thing for them.
   */
  pageOf(r: Reader, id: SystemId & { space: string }, q: PageQuery, there: Audience): Composed | null {
    const s = heardBy(r, there, findSystem(r, id));
    if (s !== null && s.space !== id.space) return null;
    // Once it is kept, a draft is the version in force like any other, and its card goes on with it.
    const isDraft = q.draft === true && q.digest !== s?.digest && !wasKept(r, id, q.digest);
    const digest = isDraft ? q.digest : s?.digest;
    const v = digest === undefined ? null : findVersion(r, id, digest);
    const plan = v?.draft.system.pages?.find((x) => x.name === q.page);
    if (v === null || digest === undefined || plan === undefined || !isVersionHeard(r, there, v)) return null;
    const row = findPage(r, id, digest, q.page);
    if (row?.space !== id.space) return null;
    return this.#shown(r, { s: isDraft ? null : s, v, plan, row });
  }

  #shown(r: Reader, o: { s: Stored | null; v: Version; plan: PagePlan; row: StoredPage }): Composed {
    const { s, v, plan, row } = o;
    const { system } = v.draft;
    const zone = ownerZone(r);
    const book =
      system.book === undefined || s === null
        ? null
        : bookView(system.book, ledgerOf(r, s, system.book), s.digest);
    const isOn = s?.state === 'on';
    const top =
      s === null
        ? 'A draft. It runs once you keep it.'
        : [
            ...(s.state === 'removed' ? ['It was removed.'] : []),
            ...[healthOf(this.#o.p, r, s).words, refusedEntry(r, s, system, plan.name)],
          ]
            .filter((x) => x !== undefined)
            .join(' ');
    const query: PageQuery = {
      ...{ system: row.slug, page: plan.name, digest: row.digest },
      ...(s === null ? { draft: true } : {}),
    };
    return {
      view: composed(row.view, {
        ...{ top, query, isOn, isWarning: s !== null, isPaper: system.book !== undefined },
        foot: [
          ...(book === null ? [] : [bookLine(book)]),
          drawnLine(row.createdAt, zone, hostsOf(system)),
        ].join('\n'),
      }),
      asOf: Math.min(row.createdAt, dataTime(row.asOf, zone) ?? row.createdAt),
      steps: isOn ? system.steps.map((x) => x.name) : [],
      pictures: filesOf(row.view),
    };
  }

  /** The page as the kit draws it, for a card that code makes and for an app that asks for the page itself. */
  drawn(
    r: Reader,
    id: SystemId & { space: string },
    q: PageQuery,
    there: Audience,
  ): { view: View; labels: Labels } | null {
    const made = this.pageOf(r, id, q, there);
    if (made === null) return null;
    const { view, steps = [], pictures = [], asOf } = made;
    const now = this.#o.p.clock.now();
    const zone = ownerZone(r);
    const query = pageQuery(view);
    const read = rowsOf(r, { ...id, there, query: { ...query } });
    const { whole, faults } = checkView(view, {
      ...{ id: NO_ID, rev: 1, by: 'bot', bot: { id: id.bot, name: 'The bot' }, last: false, now, zone },
      ...{ today: dayOf(now, zone).name, untrusted: read.labels.untrusted, drawn: DRAWN, steps },
      picture: (blob) => pictures.includes(blob),
      rows: () => ('refused' in read ? null : answered(read, {}, dayOf(now, zone).name)),
      asked: () => true,
    });
    if (whole === undefined)
      throw new XinuError('tool_failed', `the page ${q.page}: ${faults[0]?.says ?? ''}`);
    return {
      labels: read.labels,
      view: { ...whole, ready: SYSTEM_VIEW, ...(asOf === undefined ? {} : { asOf }) },
    };
  }

  /** What an app reads of one page, also where no view of it is kept. */
  answer(r: Reader, id: SystemId, page: string): SystemPage {
    const s = findSystem(r, id);
    const plan =
      s === null ? undefined : findVersion(r, s, s.digest)?.draft.system.pages?.find((x) => x.name === page);
    if (s === null || plan === undefined) throw new XinuError('not_found', 'this system has no such page');
    const row = findPage(r, s, s.digest, page);
    const drawn = this.drawn(r, s, { system: s.slug, page, digest: s.digest }, audienceOf(r, s));
    return {
      ...{ name: page, title: plan.title, digest: s.digest },
      ...(row === null || drawn === null ? {} : { writtenAt: row.createdAt, view: drawn.view }),
    };
  }

  #tap(t: Tx, { view, action, row, values, digest, clientOpId }: StepTap): string {
    const q = pageQuery(view.whole);
    if (q === null) throw new XinuError('unsupported', 'this view is no page of a system');
    const s = findSystem(t, { bot: view.bot, slug: q.system });
    if (heardBy(t, audienceOfThreads(t, [view.threadId]), s) === null) throw gone();
    return this.submit(t, {
      ...{ bot: view.bot, slug: q.system, page: q.page, form: action, clientOpId },
      values: controlsOf(view.whole, values),
      digest: digest ?? q.digest,
      ...(row === undefined ? {} : { row }),
    });
  }

  /** One entry is one run of its step, also when the app sends it twice (rule 38). */
  submit(t: Tx, e: Entry): string {
    const s = findSystem(t, e);
    if (s === null || s.state === 'removed') throw gone();
    if (s.digest !== e.digest)
      throw new XinuError('conflict', 'this page is of an earlier version. Look at it again, then send it', {
        ...{ reason: 'changed_since', digest: s.digest },
      });
    const v = findVersion(t, s, s.digest);
    const does = findPage(t, s, s.digest, e.page)?.view.actions?.find((a) => a.id === e.form)?.does;
    const step = v?.draft.system.steps.find((x) => x.name === does?.step);
    if (step === undefined) throw new XinuError('not_found', 'this page has no such form', { field: 'form' });
    const { trigger } = step;
    const isForm = trigger.kind === 'form' && trigger.page === e.page && trigger.form === e.form;
    if (!isForm && trigger.kind !== 'manual')
      throw new XinuError('invalid_argument', 'this step waits for no such tap', { field: 'form' });
    const form: FormInput = {
      ...{ id: e.form, values: e.values, at: this.#o.p.clock.now() },
      ...(e.row === undefined ? {} : { row: e.row }),
    };
    return this.#o.start(t, s, step.name, `n:p:${e.clientOpId}`, form);
  }

  /** The rows that a step kept last. A bot can show them its own way; a page of the system needs none. */
  readonly source: Omit<ViewSource, 'schema'> & { fields: JsonObject; required: string[] } = {
    fields: {
      system: { type: 'string', maxLength: 39 },
      step: { type: 'string', maxLength: 20 },
      ...{ page: { type: 'string', maxLength: 20 }, digest: { type: 'string', maxLength: 64 } },
      draft: { type: 'boolean' },
    },
    required: ['system'],
    right: { tool: 'system', operation: 'logs' },
    read: (query, { host, bot, space, call }) =>
      Promise.try(() =>
        host.store.readTx((r) =>
          rowsOf(r, { bot, space, there: audienceOfThreads(r, [call.threadId]), query }),
        ),
      ),
    changedOn: ['system.changed'],
    touches: (query, event, { bot }) => event['bot'] === bot && event['slug'] === query['system'],
  };
}

/** One of another private talk is not there. */
const heardBy = (r: Reader, there: Audience, s: Stored | null): Stored | null =>
  s !== null && isHeard(r, there, s) ? s : null;
const gone = (): XinuError => new XinuError('not_found', 'this system is not there any more');
/** A step stays on the site of its address, so this is where its pages were read. */
const hostsOf = ({ inputs }: System): string[] => [...new Set(inputs.map((x) => new URL(x).hostname))];

const OUTSIDE: Labels = { ...NONE, untrusted: true };
function rowsOf(
  r: Reader,
  { bot, space, there, query }: { bot: string; space: string; there: Audience; query: JsonObject },
): Read | Refused {
  const id = { bot, slug: typeof query['system'] === 'string' ? query['system'] : '' };
  const { page, digest, step } = query;
  if (typeof page === 'string') {
    // Its page holds all that it shows, so only its marks are read here.
    const of = typeof digest === 'string' ? findPage(r, id, digest, page) : null;
    // The line of the book under it is as it stands now, and not as when the page was drawn.
    const labels = unionLabels({ ...OUTSIDE, ...of?.labels }, keptOf(r, id).labels);
    return { rows: [], fields: [], labels: { ...labels, untrusted: true } };
  }
  const s = heardBy(r, there, findSystem(r, id));
  if (s?.space !== space) return { refused: 'you have no such system in this space', labels: OUTSIDE };
  const [run] = runsWhere(
    ...([
      r,
      `bot = ? AND slug = ? AND rows IS NOT NULL${typeof step === 'string' ? ' AND step = ?' : ''}`,
    ] as const),
    ...([[bot, s.slug, ...(typeof step === 'string' ? [step] : [])], 1] as const),
  );
  const rows = run?.rows ?? [];
  return {
    rows: rows.map(({ key, values }) => ({
      id: key,
      values: { ...(values as Record<string, Cell>), ...('key' in values ? {} : { key }) },
    })),
    fields: ['key', ...new Set(rows.flatMap((x) => Object.keys(x.values)))].filter(isFirst),
    labels: { ...s.labels, ...run?.labels, untrusted: true },
  };
}
const isFirst = (x: string, i: number, all: string[]): boolean => all.indexOf(x) === i;

const wasKept = (r: Reader, id: SystemId, digest: string): boolean =>
  findVersion(r, id, digest)?.version != null;

/** A day without an hour counts to its end, as where a step says how old its data may be. */
function dataTime(asOf: string | undefined, zone: string): number | null {
  if (asOf === undefined) return null;
  const at = Date.parse(asOf);
  if (Number.isNaN(at)) return null;
  if (!/^\d{4}-\d\d-\d\d$/.test(asOf)) return at;
  const day = new Date(at).toISOString().slice(0, 10);
  return Temporal.PlainDate.from(day).add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds;
}

/** The newest entry on this page was typed for nothing, and nobody else says so where it was typed. */
function refusedEntry(r: Reader, s: Stored, { steps }: System, page: string): string | undefined {
  const own = steps.filter((x) => x.trigger.kind === 'form' && x.trigger.page === page).map((x) => x.name);
  if (own.length === 0) return undefined;
  const marks = own.map(() => '?').join(', ');
  const [last] = runsWhere(r, `bot = ? AND slug = ? AND step IN (${marks})`, [s.bot, s.slug, ...own], 1);
  return last?.result === 'failed'
    ? `Your last entry was not taken: ${reasonWords(last.reason ?? '')}.`
    : undefined;
}

interface Around {
  top: string;
  foot?: string;
  query: PageQuery;
  /** Its forms and buttons do something. */
  isOn: boolean;
  isWarning: boolean;
  isPaper?: boolean;
}
/** The page between the two blocks of code, which no step can write or leave out. */
function composed(
  view: Pick<View, 'title' | 'blocks' | 'actions' | 'lead' | 'fixed' | 'aside'>,
  o: Around,
): JsonObject {
  const { title, aside, actions, lead, fixed = [] } = view;
  const text = (id: string, words: string, isWarning = false): View['blocks'] => [
    { type: 'text', id: `${OURS}${id}`, text: words, ...(isWarning ? { kind: 'warning' as const } : {}) },
  ];
  const own = view.blocks.filter((b) => !b.id.startsWith(OURS));
  const top = o.top === '' ? [] : text('top', o.top, o.isWarning);
  const foot = o.foot === undefined ? [] : text('foot', o.foot);
  const all = {
    ...{ v: 1, id: '', rev: 1, title, blocks: [...top, ...own, ...foot] },
    ...(aside === undefined ? {} : { aside }),
    ...(actions === undefined ? {} : { actions }),
    ...(lead === undefined ? {} : { lead }),
  } as View;
  const now = omit(o.isOn ? all : withoutForms(all), 'v', 'id', 'rev');
  const isPaper = o.isPaper ?? fixed.some((f) => f.kind === 'paper');
  return {
    ...(now as unknown as JsonObject),
    ...(isPaper ? { fixed: [{ kind: 'paper' }] } : {}),
    sources: [{ id: SYSTEM_VIEW, name: SYSTEM_VIEW, query: { ...o.query } }],
  };
}
/** Whoever fills in a form that nothing reads has typed for nothing, so it goes with its button. */
function withoutForms(view: View): View {
  const steps = new Set((view.actions ?? []).filter((a) => a.does.step !== undefined).map((a) => a.id));
  const buttons = new Set(
    view.blocks.flatMap((b) => (b.type === 'button' && steps.has(b.action) ? [b.id] : [])),
  );
  const gone = view.blocks.flatMap((b) =>
    b.type === 'section' && b.blocks.some((x) => buttons.has(x)) ? [b.id, ...b.blocks] : [],
  );
  return withoutActions(gone.length === 0 ? view : without(view, new Set(gone)), steps);
}
