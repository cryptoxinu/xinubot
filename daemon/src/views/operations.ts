import type { Block, Json, JsonObject, Labels, View } from '@xinu/proto';
import { dayOf, ownerZone } from '../engine/zone.ts';
import type { Host } from '../host.ts';
import type { JSONSchema } from '../models/types.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { CardBody, ToolContext, ToolResult } from '../tools/types.ts';
import { CHANGE_EXAMPLE, allFresh, changed, difference, opsOf, sameView, standsOut } from './change.ts';
import { resultsOf } from './agree.ts';
import { bundle, extras, FREE, GUIDE, NOT_ON, SKETCH_GUIDE, sketch } from './bundle.ts';
import { XinuError } from '../errors.ts';
import { type CheckContext, type ViewCheck, checkView } from './check.ts';
import { DRAWN, shown } from './compose.ts';
import { isObject } from './form.ts';
import { helpWith } from './help.ts';
import { keptAs, KeptViews } from './keep.ts';
import { asksForKept, keptList, reach } from './kept-words.ts';
import { type OwnExample, examplesOf } from './learn.ts';
import { lessonJson, lessonOf } from './lesson.ts';
import { filesOf, picturesFor } from './pictures.ts';
import type { LiveViews } from './live.ts';
import { type Fault, Report, type Typed } from './report.ts';
import { askedReady } from './ready.ts';
import { type Sources, beyondRun, closedIn, readSources } from './read-sources.ts';
import { leansOn, omit, textOf } from './rows.ts';
import { readable } from './spoken.ts';
import { askedToRead, keptBlocks, namesOf, readBack, saysLeft, withoutSources } from './read-back.ts';
import {
  type StoredView,
  type ViewRows,
  askedAsPage,
  cardOf,
  isOfVersion,
  isOfCode,
  newestOf,
  readRevision,
  readView,
} from './store.ts';

/** The four operations that `send_card` gains (R-407), each in the form of `registerCardKind`. */
export interface SendOperation {
  schema: JSONSchema;
  effect?: 'read';
  says?: string;
  run(args: JsonObject, ctx: ToolContext): Promise<ToolResult>;
}

const object = (name: string, required = true): JSONSchema => ({
  type: 'object',
  properties: { [name]: name === 'words' ? { type: 'string' } : { type: 'object' } },
  ...(required ? { required: [name] } : {}),
  additionalProperties: false,
});

/** What the description of `send_card` says of them. Together with their names it is all that each request pays for. */
const SEND_CARD_LINE = 'For numbers, plans, choices: help, then view.';

export function viewOperations(p: {
  host: () => Host;
  rows: () => ViewRows;
  live: () => LiveViews;
  guide: string;
}): Record<'view' | 'page' | 'change' | 'help', SendOperation> {
  const views = new BotViews(p);
  return {
    view: {
      schema: object('view'),
      says: SEND_CARD_LINE,
      run: (args, ctx) => views.send(args['view'] ?? null, ctx, false),
    },
    page: { schema: object('view'), run: (args, ctx) => views.send(args['view'] ?? null, ctx, true) },
    change: { schema: object('change'), run: (args, ctx) => views.change(args['change'] ?? null, ctx) },
    help: {
      ...{ schema: object('words', false), effect: 'read' },
      run: ({ words }, ctx) =>
        Promise.resolve(views.help(p.guide, typeof words === 'string' ? words : '', ctx)),
    },
  };
}

const said = (value: Json, more = '', isError = false): ToolResult => ({
  origin: 'system',
  content: [
    { type: 'text', text: JSON.stringify(value) },
    ...(more === '' ? [] : [{ type: 'text' as const, text: more }]),
  ],
  ...(isError ? { isError: true, applied: false } : {}),
});

/** What a view says goes back to its bot with the marks that the view carries. */
const saidOf = (view: StoredView, value: Json, isError = false): ToolResult => ({
  ...said(value, '', isError),
  ...{ origin: view.untrusted ? 'untrusted' : 'system', labels: view.labels },
});

/** The same for what was read out of its sources on the way. */
const withLabels = (r: ToolResult, labels: Labels): ToolResult => ({
  ...{ ...r, labels },
  ...(labels.untrusted ? { origin: 'untrusted' } : {}),
});

const cardBody = (whole: View, asPage: boolean): { body: JsonObject; fallback: string } => {
  const { body, fallback } = cardOf(whole, asPage);
  return { body: { ...body }, fallback };
};

const AGAIN = 'Nothing was shown. Put this right and send the whole view once more.';
const CHANGE_AGAIN = 'Nothing was changed. Put this right and send the change once more.';
const NOT_CHANGED = 'Nothing was changed: the view stands as it was. Say what is new in words.';
const ONE_DEVICE =
  'this conversation and the one that the view was made in are not seen by the same devices, so it is changed there and not from here';
const UNREAD =
  'The sources in `unread` could not be read now. All of the view stands as it was at `asOf`; say so if you use it.';
const NOT_ITS_ROWS =
  'it shows rows that you may not read in this run, so you cannot change it either; say so in your answer';
const MOST_RUNS = 1000;

class BotViews {
  readonly #p: { host: () => Host; rows: () => ViewRows; live: () => LiveViews };
  /** The runs whose last view, or last change, was sent back. */
  readonly #sentBack = new Set<string>();

  /** What the cards of a run warn of: its page says it too. */
  readonly #warned = new Map<string, Json[]>();

  constructor(p: { host: () => Host; rows: () => ViewRows; live: () => LiveViews }) {
    this.#p = p;
  }

  /** The guide, or what is wanted: with the examples that this bot has learnt, and with the views that are kept. */
  help(guide: string, words: string, ctx: ToolContext): ToolResult {
    if (words === 'free' || words === 'sketch') {
      const free = FREE.open ? GUIDE : NOT_ON;
      return { origin: 'system', content: [{ type: 'text', text: words === 'free' ? free : SKETCH_GUIDE }] };
    }
    const { store } = this.#p.host();
    if (asksForKept(words)) return store.readTx((r) => keptList(r, ctx));
    const own = words.trim() === '' ? [] : this.#learnt(ctx);
    const { text, used } = helpWith(guide, { words }, { own });
    const said: ToolResult = { origin: 'system', content: [{ type: 'text', text }] };
    return used.length === 0 ? said : withLabels(said, used.map((e) => e.labels).reduce(unionLabels));
  }

  /** An example of what this run may not read is none for it. */
  #learnt(ctx: ToolContext): OwnExample[] {
    const h = this.#p.host();
    const all = h.store.readTx((r) => examplesOf(r, ctx));
    return all.filter((e) => beyondRun(h, e.view as unknown as View, ctx.runId).length === 0);
  }

  async send(given: Json, ctx: ToolContext, asPage: boolean): Promise<ToolResult> {
    const asked = askedReady(given);
    const { bot, space, threadId } = ctx;
    const which = { bot, space, threadId, ...(isObject(given) ? { asked: given } : {}) };
    const composed = asked && this.#p.host().store.readTx((r) => asked.ready.make(r, which));
    if (composed?.none !== undefined)
      return said({ faults: [{ path: 'ready', code: 'missing', says: composed.none }] }, '', true);
    const cleaned = await this.#clean(composed?.view ?? given, ctx);
    const special: Pick<View, 'free' | 'sketch'> = {};
    const fail = (path: string, says: string, line = 1) =>
      said({ faults: [{ path, code: 'wrong_type', says, line }] }, '', true);
    if (isObject(cleaned) && ('free' in cleaned || 'sketch' in cleaned)) {
      if (!asPage) return fail('view', 'Put this in a whole page.');
      if ('free' in cleaned) {
        const checked = bundle(cleaned['free']);
        if ('says' in checked) return fail('free', checked.says, checked.line);
        special.free = checked;
      }
      if ('sketch' in cleaned) {
        const pictures = await picturesFor(
          { store: this.#p.host().store, blobs: ctx.blobs },
          cleaned,
          ctx.threadId,
        );
        const parts = sketch(cleaned['sketch'], pictures);
        if (!Array.isArray(parts)) return fail('sketch', parts.says);
        special.sketch = parts;
      }
    }
    const clean = isObject(cleaned) ? omit(cleaned, 'free', 'sketch') : cleaned;
    const lacks = asPage ? this.#unsaid(clean, ctx.runId) : [];
    const raw = lacks.length === 0 ? clean : withBlocks(clean, lacks);
    const last = this.#sentBack.has(`view ${ctx.runId}`);
    const id = this.#p.rows().newId();
    const rows = await readSources(this.#p.host(), raw, ctx);
    const read = { ...rows, labels: unionLabels(rows.labels, composed?.labels ?? NONE) };
    const around = await this.#around(raw, ctx, read, { id, rev: 1, last }, composed?.pictures);
    const { steps, asOf } = composed ?? {};
    const found = checkView(raw, { ...around, ...(steps === undefined ? {} : { steps }) });
    if (found.whole === undefined) return withLabels(this.#sendBack('view', ctx, found), read.labels);
    const whole: View = {
      ...found.whole,
      ...special,
      // Keep even an empty ready page in the set of views that are drawn anew.
      ...(asked === undefined ? {} : { ready: asked.name, sources: found.whole.sources ?? [] }),
      ...(asOf === undefined ? {} : { asOf: Math.min(asOf, found.whole.asOf ?? asOf) }),
    };
    const made: CardBody = (t, labels) => ({
      ...cardBody(whole, asPage),
      then: (card) => {
        const { threadId } = ctx;
        const row = { ...{ bot, space, threadId, cardId: card, whole }, untrusted: labels.untrusted };
        this.#p.rows().add(t, row, { by: 'bot', labels });
        if (whole.free) {
          const stored = readView(t, whole.id);
          if (!stored) throw new XinuError('conflict', 'This page could not be kept.');
          new KeptViews({ clock: this.#p.host().clock, rows: this.#p.rows }).keep(t, stored);
        }
      },
    });
    const cardId = ctx.cards.create('view', made, read.labels);
    this.#sentBack.delete(`view ${ctx.runId}`);
    if (!asPage) this.#keepWarnings(whole, ctx.runId);
    const added = lacks.map(() => ({ path: 'blocks', code: 'warned' as const }));
    const answer = answerOf({ ...found, mended: [...added, ...found.mended] }, whole, cardId, read);
    return withLabels(said(answer), read.labels);
  }

  async change(given: Json, ctx: ToolContext): Promise<ToolResult> {
    const asked = await this.#clean(given, ctx);
    const { store } = this.#p.host();
    const change = isObject(asked) ? asked : {};
    const ops = opsOf(change);
    const before = this.#mine(change, ctx, ops !== undefined);
    if ('faults' in before) return said(before, '', true);
    const beyond = new Set(beyondRun(this.#p.host(), before.whole, ctx.runId));
    if (ops === undefined) return this.#read(before, change, beyond);
    if (beyond.size > 0 && leansOn([before.whole.blocks, before.whole.aside], beyond))
      return said({ faults: [{ path: 'id', code: 'no_such_source', says: NOT_ITS_ROWS }] }, '', true);
    const elsewhere = before.threadId !== ctx.threadId;
    if (elsewhere && !store.readTx((r) => reach(r, before, ctx)).mayChange)
      return saidOf(before, { faults: [{ path: 'id', code: 'missing', says: ONE_DEVICE }] }, true);
    // Rows that have come from a source since are no other version, and a change says nothing of them.
    if (!store.readTx((r) => isOfVersion(r, before, change['rev']))) {
      const { closed } = await this.#p.live().look(before.id);
      return this.#stale(store.readTx((r) => readView(r, before.id)) ?? before, change['rev'], closed);
    }
    const report = new Report(() => this.#sentBack.has(`change ${ctx.runId}`));
    const now = changed(before.whole, ops, report);
    if (now === undefined) return this.#sendBack('change', ctx, { faults: report.faults, kinds: new Map() });
    const { view: raw, parts } = now;
    const fresh = await readSources(this.#p.host(), raw, ctx);
    // What the view brought along from its own conversation counts here too.
    const read = { ...fresh, labels: unionLabels(fresh.labels, before.labels) };
    const closed = closedIn(fresh.answers);
    const next = { id: before.id, rev: before.rev + 1, last: false };
    const around = await this.#around(raw, ctx, read, next, filesOf(before.whole));
    const found = checkView(raw, {
      ...{ ...around, out: standsOut(before.whole), asked: this.#wasAsked(before.whole, around, ctx.runId) },
      ...{ stood: resultsOf(before.whole), untouched: untouched(before.whole, raw) },
      untrusted: around.untrusted || before.untrusted,
    });
    // A part that is at fault never takes the place of one that was right.
    if (found.whole === undefined)
      return withLabels(
        this.#sendBack('change', ctx, closed.length === 0 ? found : unsaid(found)),
        read.labels,
      );
    // What was not sent again is as old as it was.
    const isFresh = allFresh(before.whole, found.whole, parts);
    const asOf = Math.min(
      found.whole.asOf ?? around.now,
      isFresh ? Infinity : (before.whole.asOf ?? around.now),
    );
    const { simple } = before.whole;
    const whole: View = {
      ...found.whole,
      ...extras(before.whole),
      asOf,
      ...(simple === undefined ? {} : { simple }),
    };
    this.#sentBack.delete(`change ${ctx.runId}`);
    const answer = (now: View): ToolResult =>
      withLabels(
        said(answerOf(closed.length === 0 ? found : unsaid(found), now, before.cardId, read)),
        read.labels,
      );
    // One that a part composes stays so until its bot has changed anything in it.
    if (sameView(omit(before.whole, 'ready'), whole)) return answer(before.whole);
    const page = store.readTx((r) => askedAsPage(r, before));
    if (page === null) {
      // A kept view can outlive its card. Commit the view and the tool result without making another card.
      return ctx.commit((t) => {
        const current = readView(t, before.id);
        if (
          current === null ||
          current.keptAt === null ||
          !reach(t, current, ctx).mayChange ||
          isOfCode(t, current.id)
        )
          return said({ faults: [{ path: 'id', code: 'missing', says: 'the view is gone' }] }, '', true);
        // A purge can change the body without raising the revision.
        if (current.rev !== before.rev || JSON.stringify(current.whole) !== JSON.stringify(before.whole))
          return this.#stale(current, change['rev'], closed);
        const labels = unionLabels(this.#p.host().port('labels').read(ctx.threadId).labels, read.labels);
        this.#p.rows().next(t, current, whole, { by: 'bot', labels, untrusted: labels.untrusted });
        return answer(whole);
      });
    }
    const made: CardBody = (t, labels) => ({
      ...cardBody(whole, page),
      then: () => this.#p.rows().next(t, before, whole, { by: 'bot', labels, untrusted: labels.untrusted }),
    });
    ctx.cards.update(before.cardId, made, read.labels, { elsewhere });
    return answer(whole);
  }

  /**
   * The view as an app would get it now, with the rows that its sources have. What this run may not read, by its own tools
   * or by the walls of its bot as they stand now, is left out, whoever has made the view.
   */
  async #read({ id }: StoredView, change: JsonObject, beyond: ReadonlySet<string>): Promise<ToolResult> {
    const { store } = this.#p.host();
    const { unread, closed } = await this.#p.live().look(id);
    const view = store.readTx((r) => readView(r, id));
    if (view === null)
      return said({ faults: [{ path: 'id', code: 'missing', says: 'the view is gone' }] }, '', true);
    const { view: open, left } = withoutSources(view.whole, new Set([...beyond, ...closed]));
    return saidOf(view, {
      ...{ ...readBack(open, askedToRead(change)), ...saysLeft(left) },
      ...(unread.length === 0 ? {} : { unread, asOf: view.whole.asOf ?? null, unreadSays: UNREAD }),
    });
  }

  /** What a change does not touch is asked about no second time. */
  #wasAsked(before: View, around: CheckContext, runId: string): (f: Fault) => boolean {
    if (this.#sentBack.has(`change ${runId}`)) return () => true;
    const stood = new Set(checkView(before, { ...around, out: standsOut(before) }).faults.map((f) => f.says));
    return (f) => stood.has(f.says);
  }

  #keepWarnings(view: View, runId: string): void {
    const warnings = view.blocks.filter((b) => b.type === 'text' && b.kind === 'warning');
    if (warnings.length === 0) return;
    const [oldest] = this.#warned.keys();
    if (this.#warned.size >= MOST_RUNS && oldest !== undefined) this.#warned.delete(oldest);
    const had = this.#warned.get(runId) ?? [];
    this.#warned.set(runId, [...had, ...warnings.map((b) => omit(b, 'id', 'when') as unknown as Json)]);
  }

  /** The warnings of the cards of this run that the page says nowhere. */
  #unsaid(page: Json, runId: string): Json[] {
    const words = readable(page);
    return (this.#warned.get(runId) ?? []).filter((b) => isObject(b) && !words.includes(textOf(b['text'])));
  }

  /**
   * The view that a change names by its id, or by the name under which the owner keeps it, or why it cannot be changed.
   * One that is kept is the bot's in every conversation of the space, any other only where it was made.
   */
  #mine(
    { id }: JsonObject,
    ctx: ToolContext,
    editing: boolean,
  ): StoredView | { faults: Json; [k: string]: Json } {
    const { bot, space, threadId } = ctx;
    const store = this.#p.host().store;
    const fault = (path: string, code: Fault['code'], says: string): { faults: Json } => ({
      faults: [{ path, code, says, example: CHANGE_EXAMPLE }],
    });
    const view = store.readTx((r) => {
      if (typeof id !== 'string') return null;
      const named = readView(r, id) ?? readView(r, keptAs(r, { bot, space }, id)?.id ?? '');
      if (named === null || !reach(r, named, ctx).mayRead) return null;
      return editing && isOfCode(r, named.id) ? null : named;
    });
    if (view === null) {
      const newest = store.readTx((r) => newestOf(r, { bot, threadId }));
      const hint = newest === null ? 'send one with `view` first' : `the newest is ${newest}`;
      return fault(
        'id',
        'missing',
        `\`id\` names a view that you made in this conversation, or one that is kept: \`help\` with "kept" lists those; ${hint}`,
      );
    }
    return view;
  }

  /** The view has moved on: the bot gets what has changed since the revision that it knew. */
  #stale(view: StoredView, rev: Json | undefined, closed: readonly string[]): ToolResult {
    const { view: now, left } = withoutSources(view.whole, new Set(closed));
    const known =
      typeof rev !== 'number' ? null : this.#p.host().store.readTx((r) => readRevision(r, view.id, rev));
    const moved = known === null ? undefined : new Set(difference(known.whole, now).blocks);
    const { blocks, ...rest } = keptBlocks(now.blocks.filter((b) => moved?.has(b.id) !== false));
    const fault: Fault = {
      ...{ path: 'rev', code: 'stale' },
      says: `the view stands at revision ${view.rev} now; \`changed\` has what is new. Send the change for that revision`,
    };
    return saidOf(
      view,
      {
        ...{ faults: [{ ...fault }], id: view.id, rev: view.rev, title: now.title },
        ...{ blocks: namesOf(now), changed: blocks ?? [], ...rest, ...saysLeft(left) },
      },
      true,
    );
  }

  /**
   * Without secrets, and with the site of each source that a text names as `[s3]`. The view keeps the name, so that no
   * later run is needed to read it.
   */
  async #clean(given: Json, { runId, threadId }: ToolContext): Promise<Json> {
    const h = this.#p.host();
    const sources = h.optional('citations');
    await sources?.load(runId);
    const named = (v: Json): Json => {
      if (typeof v === 'string') return sources?.named(runId, v) ?? v;
      if (Array.isArray(v)) return v.map(named);
      return isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, named(x)])) : v;
    };
    return h.port('redactor').redactJson(named(given), 'store', { thread: threadId }).value;
  }

  async #around(
    raw: Json,
    ctx: ToolContext,
    read: Sources,
    o: { id: string; rev: number; last: boolean },
    held: readonly string[] = [],
  ): Promise<CheckContext> {
    const h = this.#p.host();
    const now = ctx.clock.now();
    const pictures = await picturesFor({ store: h.store, blobs: ctx.blobs }, raw, ctx.threadId);
    const { labels } = h.port('labels').read(ctx.threadId);
    return h.store.readTx((r) => ({
      zone: ownerZone(r),
      ...{ ...o, by: 'bot', bot: { id: ctx.bot, name: nameOf(h, r, ctx.bot) } },
      ...{ now, today: dayOf(now, ownerZone(r)).name, drawn: DRAWN },
      untrusted: labels.untrusted || read.labels.untrusted,
      picture: (blob) => pictures.has(blob) || held.includes(blob),
      rows: ({ id }) => read.answers.get(id) ?? null,
    }));
  }

  /** Once with what is wrong and one example; the second time a view goes out without the part at fault. */
  #sendBack(
    what: 'view' | 'change',
    ctx: ToolContext,
    found: Pick<ViewCheck, 'faults' | 'kinds'>,
  ): ToolResult {
    const key = `${what} ${ctx.runId}`;
    const second = this.#sentBack.delete(key);
    const [oldest] = this.#sentBack;
    if (this.#sentBack.size >= MOST_RUNS && oldest !== undefined) this.#sentBack.delete(oldest);
    if (!second) this.#sentBack.add(key);
    const lesson = lessonJson(lessonOf(found.faults, found.kinds));
    return said(lesson, what === 'view' ? AGAIN : second ? NOT_CHANGED : CHANGE_AGAIN, true);
  }
}

/** Without what the answer would give away of rows that the bot may read no more: a sum in a sentence or beside a figure. */
const unsaid = (found: ViewCheck): ViewCheck => ({
  ...omit(found, 'look'),
  faults: found.faults.map((f) =>
    f.code === 'no_such_source' ? f : { path: f.path, code: f.code, says: 'this part cannot be drawn so' },
  ),
  ...(found.typed === undefined ? {} : { typed: found.typed.map(({ path }) => ({ path })) }),
});

/** The blocks of a view that stand in a change of it word for word. */
function untouched(before: View, now: JsonObject): ReadonlyMap<string, Block> {
  const { blocks } = now;
  const said = new Set((Array.isArray(blocks) ? blocks : []).map((b) => JSON.stringify(b)));
  return new Map(before.blocks.filter((b) => said.has(JSON.stringify(b))).map((b) => [b.id, b]));
}

const withBlocks = (view: Json, more: Json[]): Json =>
  isObject(view) && Array.isArray(view['blocks']) ? { ...view, blocks: [...view['blocks'], ...more] } : view;

/** The name that the sentences of code use: that of the list of bots, else the short one with a capital. */
export function nameOf(h: Host, r: Pick<Tx, 'prepare'>, bot: string): string {
  const all = h.optional('botList')?.list(r) ?? [];
  const name = all.find((b) => b.slug === bot)?.name ?? bot;
  return name.replace(/^\p{Ll}/u, (c) => c.toUpperCase());
}

/** What a card does not show is said beside it. */
const SAY_IT =
  'The parts in `leftOut` are not drawn, or only as words. Say in your answer what they were to say.';

/** Where a figure was typed. Where code has another number, that one is drawn, and both are told. */
const typedOf = (typed: readonly Typed[]): Json[] =>
  typed
    .toSorted((a, b) => Number(b.is !== undefined) - Number(a.is !== undefined))
    .slice(0, 12)
    .map(({ path, sent, is }) => (is === undefined ? path : { path, sent: sent ?? null, drawn: is }));

/** The result of the step, which is the record of the run: what code changed, and what it left out and why (rule 10). */
function answerOf(found: ViewCheck, whole: View, cardId: string, { answers }: Sources): Json {
  const { mended, faults } = found;
  const out = shown(whole).blocks.flatMap((b) => (b.type === 'left_out' ? [b.id] : []));
  const undrawn = whole.blocks.flatMap((b) => (DRAWN.has(b.type) ? [] : [b.id]));
  const lacks = [...new Set([...out, ...found.leftOut, ...undrawn])];
  const read = [...answers].flatMap(([id, a]): [string, Json][] =>
    a === null ? [] : [[id, 'rows' in a ? a.rows.length : a.refused]],
  );
  return {
    ...{ viewId: whole.id, rev: whole.rev, cardId },
    mended: mended.slice(0, 20).map((m) => ({ ...m })),
    leftOut: lacks,
    // How many rows each source gave, or why it gave none: the bot may not have seen them itself.
    ...(read.length === 0 ? {} : { read: Object.fromEntries(read) }),
    // A figure that the bot typed though code could have worked it out (R-405).
    ...((found.typed ?? []).length === 0 ? {} : { typed: typedOf(found.typed ?? []) }),
    ...(found.look === undefined ? {} : { look: found.look }),
    ...(lacks.length === 0 ? {} : { say: SAY_IT }),
    ...(faults.length === 0
      ? {}
      : { faults: faults.slice(0, 12).map(({ path, code, says }) => ({ path, code, says })) }),
  };
}
