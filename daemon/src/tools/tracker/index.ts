import type { Json, JsonObject, Labels } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import {
  entryLine,
  filled,
  isLog,
  labelsOf,
  nameOf,
  ownersWord,
  partedBy,
  tellEntry,
  todayOf,
} from '../../capture/entry.ts';
import { MARK } from '../../capture/mark.ts';
import type { WholeTable } from '../../documents/query/whole.ts';
import { type Given, sourceOf as fileOf } from '../../documents/source-of.ts';
import type { TableRef } from '../../documents/types.ts';
import type { DocSource, Workbooks } from '../../documents/reader.ts';
import { putNotice } from '../../engine/health.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import { keptElsewhere } from '../../memory/pass/turns.ts';
import { staysInside } from '../../memory/rounds.ts';
import type { Pictures } from '../../pictures/types.ts';
import { outsideName } from '../../policy/outside-name.ts';
import type { Clock } from '../../ports.ts';
import type { BlobStore, Store, Tx } from '../../store/index.ts';
import { threadOfRun } from '../../store/talks.ts';
import type { Proposals } from '../../bots/proposals.ts';
import { unionLabels } from '../../store/tx.ts';
import { type Aims, saidOf } from '../../trackers/aims/aims.ts';
import { COUNTS } from '../../trackers/aims/ask.ts';
import { EVERY } from '../../trackers/aims/types.ts';
import { type DefineParts, type Wanted, define } from '../../trackers/define.ts';
import { isApproved, keepsDrafts } from '../../trackers/drafts.ts';
import { evidenceFor, givenIn, standsIn, unsaidIn } from '../../trackers/evidence.ts';
import {
  type Filled,
  type List,
  MOST_ROWS,
  fillRows,
  listOf,
  mapped,
  dropRows,
  rowsToDrop,
  pastedIn,
  separatorOf,
} from '../../trackers/fill.ts';
import { AskFirst, type Keepers } from '../../trackers/keeper.ts';
import { leftOutOf } from '../../trackers/metric-document.ts';
import { approveByOrder, offeredOf, rejectedMailFigure, waitingCards } from '../../trackers/metric-review.ts';
import { staleFigures, usableFigure } from '../../trackers/metrics.ts';
import { askOwner } from '../../trackers/proposals.ts';
import { quoteOf } from '../../trackers/claims.ts';
import { labelsOfRows, query, sourceOf } from '../../trackers/query.ts';
import { MOST_PATTERNS } from '../../trackers/capture-form.ts';
import { NeedsRates } from '../../trackers/one-sum.ts';
import { isReceipts } from '../../trackers/receipts.ts';
import { doublesIn, extrasIn } from '../../trackers/same-purchase.ts';
import { sumsOf } from '../../trackers/sums.ts';
import {
  collectionsIn,
  countRows,
  findCollection,
  findRow,
  liveRows,
  maySee,
  originIn,
  revisionsOf,
  titleOf,
} from '../../trackers/rows.ts';
import { type Order, askedBy, orderIn } from '../../trackers/said.ts';
import { checkedValues, conditionsOf, refuse, sortOf, writeSchema } from '../../trackers/schema.ts';
import { Keys, type RecordStore, requireRight, requireSight } from '../../trackers/store.ts';
import { FIGURES } from '../../voices/claims.ts';
import {
  FIELD_TYPES,
  OPS,
  type Collection,
  type Evidence,
  type FieldDef,
  type Pattern,
  type RowOf,
  type Schema,
  type Values,
  isEmpty,
  textOf,
} from '../../trackers/types.ts';
import { periodName } from '../../trackers/times.ts';
import {
  ANY_FIGURE,
  CHECK,
  PROMPTS,
  answerFor,
  figureNamed,
  openQuestion,
} from '../../voices/figure-question.ts';
import { isCurrency, same, shown } from '../../trackers/values.ts';
import type { RatesFound, RatesPort } from '../../lookups/rates.ts';
import type { SheetLinks } from '../../sheet-links/follow.ts';
import { switchedOff } from '../../routes.ts';
import { forAnswer } from '../cards/for-answer.ts';
import { BULK } from '../files/files-write.ts';
import { bytes } from '../files/parts.ts';
import { NONE } from '../labels.ts';
import { cardOf } from '../outcome.ts';
import type { LabelStore, Tool, ToolContext, ToolResult, WaitEnd } from '../types.ts';
import { type ExtractParts, extractOne } from './extract.ts';
import { follow, unfollow } from './link.ts';
import { type Told, isWhole, provenBy, toldIn, withRow } from './told.ts';

/** The notice after a `fill`, whose Undo takes back all of it. */
export const FILLED = 'tracker_filled';
const PASTED = 'pasted';
/** For the turn of the file, and for reading and writing it. */
const FILL_MS = 150_000;
/** For the look at the item, and two questions about it. */
const EXTRACT_MS = 150_000;
const MOST_REASON = 300;
/** Rows that a bot chooses for one sum. */
const MOST_IDS = 500;
const NEEDS_SOURCE =
  'needs the source in which it stands: give source, the id or address from a result, or ask the owner';
const LEAVE_OUT = 'Leave the figure out.';
/** `what`: a figure and its period, of which nothing is approved. */
class NoFigure extends AskFirst {
  readonly what: string;
  constructor(what: string) {
    super(PROMPTS.run(what), [CHECK, 'Leave it out']);
    this.what = what;
  }
}

export interface TrackerToolParts extends DefineParts {
  store: () => Store;
  records: () => RecordStore;
  proposals: () => Proposals;
  blobs: () => BlobStore;
  labels: () => Pick<LabelStore, 'read'>;
  workbooks: () => Promise<Workbooks>;
  keepers: Pick<Keepers, 'ifThere'>;
  aims: Aims;
  /** Which trackers follow a sheet. Null while that part is off. */
  links: () => SheetLinks | null;
  /** Null: nothing here reads pictures. */
  pictures: () => Pick<Pictures, 'attachmentNote'> | null;
  /** What reads a mail or a meeting that the check of a run has found. */
  extracting: Pick<ExtractParts, 'call' | 'mail' | 'calendar' | 'enclosed'>;
  /** What one currency is worth in another today. Null: that part is off. */
  rates: () => RatesPort | null;
  clock: Clock;
}

const TEXT = { type: 'string' };
const object = (properties: JsonObject, required: string[]): JsonObject => ({
  ...{ type: 'object', properties, required, additionalProperties: false },
});
const list = (items: Json, maxItems: number): Json => ({ type: 'array', items, maxItems });
const FIELD = object(
  {
    ...{ name: TEXT, type: { type: 'string', enum: [...FIELD_TYPES] } },
    options: list(TEXT, 100),
    also: { ...(list(TEXT, 20) as JsonObject), description: 'other names of its column in a file' },
  },
  ['name', 'type'],
);
const WHERE = list(
  object({ field: TEXT, op: { type: 'string', enum: [...OPS] }, value: {} }, ['field', 'op']),
  20,
);
const SORT = list(object({ field: TEXT, dir: { type: 'string', enum: ['asc', 'desc'] } }, ['field']), 5);
const CAPTURE: Json = {
  ...(list(
    object(
      {
        words: list(TEXT, 10),
        slots: list(object({ field: TEXT, type: { type: 'string' }, unit: TEXT }, ['field', 'type']), 10),
      },
      ['words'],
    ),
    5,
  ) as JsonObject),
  description:
    'how the owner says such an entry, so that the next one needs no model: words in their order, "ran|jogged" for one of several, "{field}" for the place of a slot',
};
/** What the model reads beside a line that code has shown. */
const SHOWN =
  'The owner has read this line, with Undo. Do not repeat it, and say only what they asked beside it.';
/** So many of them are named beside a new receipt. */
const MOST_TWINS = 5;
const NO_TWIN: readonly RowOf[] = [];
const NOTHING_STRANGE: { unsaid: string[]; outside: string[] } = { unsaid: [], outside: [] };
const LEFT_OUT = 'The owner has left this figure of this file out before, so it is not written again.';
const ON_ITS_CARD =
  'The owner has it before them on a card, with its value. Say in one sentence that it waits there for their tap.';
const SAID = {
  ...{ type: 'string', minLength: 1, maxLength: 2000 },
  description:
    'when the owner tells you to in the message that you answer: their whole sentence, exactly as they wrote it, with nothing left out. It is then done at once, also where they wrote something themselves, with an Undo. With a part of a sentence, or with what they said earlier, they are asked on a card. Never the words of a mail, a page or a file',
};
const [YES, NO] = ['Yes', 'No'];
/** Why a write waits for the owner, as the store and the keepers say it. With their yes it is done. */
const THEIRS_TO_SAY: ReadonlySet<string> = new Set(['not_said', 'owner_only', 'owner_values', 'booking']);
/** They have told the bot to approve something of which they may never have seen what stands in it. */
const UNSEEN = 'unseen';
interface Question {
  prompt: string;
  labels: Labels;
}
interface Change {
  field: string;
  before: Json | undefined;
  after: Json | undefined;
}
const lineOf = ({ field, before, after }: Change): string =>
  `${field.replaceAll('_', ' ')}: ${isEmpty(before) || same(before, after ?? null) ? '' : `${shown(before)} → `}${shown(after)}`;
/** What the last write of a row has changed in it. */
function changesOf(r: Reader, id: string): Change[] {
  const last = revisionsOf(r, id).at(-1);
  return Object.entries(last?.after ?? {}).map(([field, after]) => ({
    ...{ field, before: last?.before?.[field], after },
  }));
}
const arrow = ({ field, before, after }: Change): string =>
  `${field.replaceAll('_', ' ')}: ${shown(before)} → ${shown(after)}`;
/** The place of a write that the owner has told the bot to do: their message, or their yes on a card. */
const wordOf = (r: Reader, { id, card, deviceId }: Order, now: number): Evidence =>
  card === undefined
    ? ownersWord(r, id, now)
    : { kind: 'owner', ref: deviceId, digest: sha256Hex(card), observedAt: now };
/** So many fields are named in the line about a change. */
const MOST_NAMED = 3;
const GUESSED = 'The source gives no such day. Say in your answer that it is a guess, and of which row.';
const PERHAPS_SAME =
  'Both rows stay, and both count in sums. Tell the owner once, in one sentence, that this may be the same purchase. Remove one only when they say that it is';
/** Receipts that may be the one just written, as the invoice of an order, or a photo of what came by mail. */
function perhapsThere(r: Reader, c: Collection, id: string): readonly RowOf[] {
  if (!isReceipts(c)) return NO_TWIN;
  const rows = liveRows(r, c);
  const others = doublesIn(rows).get(id) ?? [];
  return rows.filter((x) => others.includes(x.id)).slice(0, MOST_TWINS);
}
const perhapsTwice = (r: Reader, c: Collection): JsonObject => {
  const { length } = extrasIn(liveRows(r, c));
  return length === 0 ? {} : { mayBeDouble: length };
};
const LINKS = { effect: 'internal_write', deletes: false, labels: 'per_result' } as const;
const COLLECTION = { type: 'string', minLength: 1, maxLength: 64 };

const inWords = (f: FieldDef): string =>
  `${f.name}: ${f.type}${f.options === undefined ? '' : ` (${f.options.join(', ')})`}`;
const answer = (value: JsonObject, labels: Labels): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value) }],
  ...{ origin: labels.untrusted ? 'untrusted' : 'system', labels },
});

/** The typed tables of a space. Code keeps the rights, the types and where each value is from; the bot only asks. */
export function trackerTool(o: TrackerToolParts): Tool {
  const read = <T>(fn: (r: Reader) => T): T => o.store().readTx(fn);
  /** A result that names no row: private, and of this space. */
  const ofSpace = (ctx: ToolContext, name: string): Labels => ({
    ...{ ...NONE, private: true, spaces: [ctx.space] },
    privateSources: [sourceOf({ space: ctx.space, slug: name })],
  });

  const aboutOf = (slug: string): JsonObject => {
    const about = o.files.template(slug)?.about;
    return about === undefined ? {} : { about };
  };

  const followsOf = (r: Reader, space: string, slug: string): JsonObject => {
    const link = o.links()?.of(r, space, slug) ?? null;
    return link === null ? {} : { follows: { ...link } };
  };

  async function linkOrNot(
    op: 'link' | 'unlink',
    a: JsonObject,
    ctx: ToolContext,
    answers: readonly string[] = [],
  ): Promise<ToolResult> {
    const slug = textOf(a['collection']);
    const links = o.links();
    if (links === null) throw switchedOff('sheet-links');
    const { labels } = o.labels().read(ctx.threadId);
    const shared = op === 'link' ? read((r) => links.shared(r, ctx.space, slug)) : null;
    const who = shared === null ? null : await links.readers(ctx.space, shared, ctx.signal);
    const own = unionLabels(ofSpace(ctx, slug), labels);
    if (op === 'unlink')
      return ctx.commit((t) =>
        answer(
          t.savepoint(() => unfollow(t, links, slug, ctx)),
          own,
        ),
      );
    return orAskThem(a, ctx, answers, {
      labels: own,
      work: (t, order) =>
        answer(
          t.savepoint(() => follow(t, links, slug, ctx, { who, goes: a['goes'], order })),
          own,
        ),
      question: (r) => {
        const file = links.sheetOf(r, ctx.space, slug);
        const both =
          a['goes'] === 'both' ? ' What changes in the tracker is then written into the sheet, too.' : '';
        return file === null
          ? null
          : { prompt: `Shall I keep ${nameOf(slug)} in step with ${file.name}?${both}`, labels: NONE };
      },
    });
  }

  /** What the owner wants to reach with a tracker, and where that stands: code has reckoned it. */
  const aimsOf = (r: Reader, ctx: ToolContext, slug: string): JsonObject => {
    const all = o.aims.standing(r, { space: ctx.space, bot: ctx.bot, collection: slug });
    return all.length === 0 ? {} : { aims: all.map(saidOf) };
  };
  function aim(a: JsonObject, ctx: ToolContext): ToolResult {
    const { labels } = o.labels().read(ctx.threadId);
    return ctx.commit((t) =>
      t.savepoint(() => {
        const { aim: n, collection, says } = o.aims.asked(t, a, ctx, o);
        return answer({ aim: n, shown: says, note: SHOWN }, unionLabels(ofSpace(ctx, collection), labels));
      }),
    );
  }

  function listAll(ctx: ToolContext): ToolResult {
    return read((r) => {
      const there = collectionsIn(r, ctx.space).filter((c) => maySee(r, c, ctx.bot));
      const withRows = there.flatMap((c) => {
        const rows = countRows(r, c);
        const more = aimsOf(r, ctx, c.slug);
        return rows === 0 && more['aims'] === undefined ? [] : [{ c, rows, more }];
      });
      const labels = withRows.map(({ c }) => labelsOfRows(r, c, [])).reduce(unionLabels, ofSpace(ctx, '*'));
      const templates = o.files.templates.filter((x) => findCollection(r, ctx.space, x.slug) === null);
      return answer(
        {
          trackers: withRows.map(({ c, rows, more }) => ({
            ...{ collection: c.slug, rows, fields: c.schema.fields.map(inWords), key: c.schema.key },
            ...{ views: c.schema.views.map((v) => v.name), writes: c.schema.writers.includes(ctx.bot) },
            ...aboutOf(c.slug),
            ...followsOf(r, ctx.space, c.slug),
            ...more,
          })),
          // One of these begins with its first row.
          ready: templates.map((x) => ({
            ...{ collection: x.slug, fields: x.fields.map(inWords), key: x.key, ...aboutOf(x.slug) },
          })),
        },
        labels,
      );
    });
  }

  /** `found`: the rates for the one sum that the owner has asked for. Without them it throws `NeedsRates` where it needs any. */
  function queryRows(a: JsonObject, ctx: ToolContext, ask = true, found?: RatesFound): ToolResult {
    const slug = textOf(a['collection']);
    const to = a['oneSumIn'] === undefined ? null : textOf(a['oneSumIn']).toUpperCase();
    if (to !== null && !isCurrency(to)) refuse('oneSumIn', 'is the code of a currency, such as EUR');
    return read((r) => {
      const there = findCollection(r, ctx.space, slug);
      const template = there === null ? o.files.template(slug) : null;
      if (template !== null && slug !== FIGURES)
        return answer({ records: [], total: 0, draftsLeftOut: 0 }, ofSpace(ctx, slug));
      const c = requireSight(
        r,
        there ?? (template === null ? null : { space: ctx.space, slug, schema: template }),
        slug,
        ctx.bot,
      );
      const { fields } = c.schema;
      const wanted = a['fields'] as string[] | undefined;
      const odd = wanted?.find((f) => !fields.some((x) => x.name === f));
      if (odd !== undefined) refuse('fields', `are some of ${fields.map((f) => f.name).join(', ')}`);
      const where = conditionsOf(a['where'], fields);
      const figures =
        slug === FIGURES ? { today: todayOf(r, ctx.clock), stale: staleFigures(r, ctx.space) } : undefined;
      const got = query(r, c, {
        ...{ where, sort: sortOf(a['sort'], fields) },
        ...(figures === undefined ? {} : { figures }),
        ...{ limit: Number(a['limit'] ?? 25), includeDraft: a['includeDraft'] === true },
        ...(typeof a['after'] === 'string' ? { after: a['after'] } : {}),
        ...(Array.isArray(a['ids']) ? { ids: a['ids'] as string[] } : {}),
      });
      if (
        ask &&
        figures !== undefined &&
        got.total === 0 &&
        a['includeDraft'] !== true &&
        a['ids'] === undefined
      ) {
        const named = (field: string): string =>
          textOf(where.find((w) => w.field === field && w.op === 'eq')?.value)
            .trim()
            .slice(0, 100);
        const period = periodName(named('period'), figures.today);
        throw new NoFigure(figureNamed(named('metric') || ANY_FIGURE, period));
      }
      const doubles = isReceipts(c) ? doublesIn(liveRows(r, c)) : null;
      const keeper = o.keepers.ifThere(slug);
      const toShow = keeper?.shows;
      // A sum tells something of every row in it, and not only of those on this page.
      const isSeen = (f: string): boolean => wanted === undefined || wanted.includes(f);
      const added =
        keeper?.adds(slug) ?? fields.flatMap((f) => (f.type === 'money' && isSeen(f.name) ? [f.name] : []));
      if (to !== null && (added.length === 0 || slug === FIGURES))
        refuse('oneSumIn', 'is for a tracker whose amounts of money are added up');
      const every = added.length === 0 || (keeper === null && got.total === 0) ? null : got.every();
      const shows = (data: Values): Values =>
        wanted === undefined ? data : Object.fromEntries(wanted.map((f) => [f, data[f] ?? null]));
      return answer(
        {
          records: got.rows.map(({ id, collection, data, rev, origin, updatedAt }) => {
            const [age, doubt] = [keeper?.age(r, data) ?? null, keeper?.doubt(data) ?? null];
            const stale = figures?.stale.has(id) === true;
            const quote =
              figures !== undefined && !stale && usableFigure(c, data) ? quoteOf({ id, rev, data }) : null;
            return {
              ...{ id, collection, data: shows(data), rev, origin, updatedAt },
              ...(keepsDrafts(c) && !isApproved(data) ? { draft: true } : {}),
              ...(stale ? { stale: true } : {}),
              ...(quote === null ? {} : { quote }),
              ...(age === null ? {} : { old: age }),
              ...(doubt === null ? {} : { twice: doubt }),
              ...(doubles?.has(id) === true ? { perhapsSameAs: doubles.get(id) ?? [] } : {}),
            };
          }),
          ...{ total: got.total, draftsLeftOut: got.draftsLeftOut },
          ...(got.next === undefined ? {} : { next: got.next }),
          ...aimsOf(r, ctx, slug),
          ...(got.total === 0 || toShow === undefined ? {} : { toShow }),
          ...(every === null
            ? {}
            : sumsOf(r, every, {
                ...{ keeper, fields: added },
                ...(to === null ? {} : { one: { to, ...(found === undefined ? {} : { found }) } }),
                mayBeDouble: new Set(isReceipts(c) ? extrasIn(every).map((x) => x.id) : []),
              })),
        },
        every === null ? got.labels : labelsOfRows(r, c, every),
      );
    });
  }

  /** One sum over several currencies. The bank is asked only where there are several, and only once the owner has said yes. */
  async function withOneSum(a: JsonObject, ctx: ToolContext, end?: WaitEnd): Promise<ToolResult> {
    try {
      return queryRows(a, ctx);
    } catch (e) {
      if (!(e instanceof NeedsRates)) throw e;
    }
    const call = { tool: 'tracker', operation: 'query', ...(end === undefined ? {} : { end }) };
    const found = (await o.rates()?.today(ctx, call)) ?? { why: 'Exchange rates are not to be had here.' };
    return 'wait' in found
      ? { ...found.wait, labels: ofSpace(ctx, textOf(a['collection'])) }
      : queryRows(a, ctx, true, found);
  }

  /** What stands in a mail or a meeting, as code and one question of its own have read it. This run hears no word of it. */
  function extract(a: JsonObject, ctx: ToolContext): Promise<ToolResult> {
    const slug = textOf(a['collection']);
    const odd = ['key', 'values', 'capture'].find((f) => a[f] !== undefined);
    if (odd !== undefined) refuse(odd, 'is not given with an extractor: the source says it');
    const { labels } = o.labels().read(ctx.threadId);
    const stagesOf = (r: Reader, space: string): readonly string[] =>
      (findCollection(r, space, slug)?.schema ?? o.files.template(slug))?.fields.find(
        (f) => f.name === 'stage',
      )?.options ?? [];
    return extractOne(
      { ...o.extracting, store: o.store, records: o.records, read, stagesOf },
      { collection: slug, extractor: textOf(a['extractor']), source: textOf(a['source']) },
      ctx,
      (value) => answer(value, unionLabels(ofSpace(ctx, slug), labels)),
    );
  }

  function upsert(a: JsonObject, ctx: ToolContext, answers: readonly string[] = []): ToolResult {
    const slug = textOf(a['collection']);
    if (a['values'] === undefined) refuse('values', 'are needed: the fields and what goes into them');
    const { labels } = o.labels().read(ctx.threadId);
    const source = a['source'] as string | undefined;
    const isPhoto = source !== undefined && read((r) => givenIn(r, ctx.runId, source)) !== null;
    const photo = isPhoto ? (o.pictures()?.attachmentNote(source, ctx.threadId) ?? null) : null;
    const write = (t: Tx, order: Order | null): ToolResult =>
      t.savepoint(() => {
        const changeId = o.records().newChange();
        const c = requireSight(
          t,
          o.records().collectionFor(t, { space: ctx.space, slug, changeId, runId: ctx.runId }),
          ...([slug, ctx.bot] as const),
        );
        requireRight(t, c, ctx.bot);
        const given = givenTo(c, a);
        if (order?.card !== undefined)
          return writeAsked(t, c, ctx, {
            ...given,
            order,
            labels: unionLabels(ofSpace(ctx, slug), labels),
            changeId,
          });
        const told = source === undefined ? toldIn(t, { ...ctx, labels }) : null;
        const row = { ...given.key, ...given.values };
        const isUnsure = a['said'] !== undefined && order === null;
        const more = provenBy(t, c, { ...{ given: a['capture'], told, at: ctx.clock.now() }, row });
        return writeOne(t, more.length === 0 ? c : withPatterns(t, c, more, ctx), ctx, {
          ...{ ...given, source, photo, told, order, isUnsure, labels, changeId, isFirst: false },
        });
      });
    return orAskThem(a, ctx, answers, {
      ...{ labels: unionLabels(ofSpace(ctx, slug), labels), work: write },
      question: (r) => askToWrite(r, a, ctx),
    });
  }
  const givenTo = (c: Collection, a: JsonObject): { key: Values; values: Values } =>
    a['key'] === undefined
      ? partedBy(c, a['values'] as Values)
      : { key: a['key'] as Values, values: a['values'] as Values };

  /** Such a write in the words of code, with all that it would put there. Null: there is nothing to ask about. */
  function askToWrite(r: Reader, a: JsonObject, ctx: ToolContext): Question | null {
    const slug = textOf(a['collection']);
    const schema = o.files.template(slug);
    const c =
      findCollection(r, ctx.space, slug) ?? (schema === null ? null : { space: ctx.space, slug, schema });
    // A figure has a card of its own.
    if (c === null || slug === FIGURES) return null;
    const { key, values } = givenTo(c, a);
    const all = checkedValues(c, { ...values, ...key });
    const row = rowOf(r, c, all);
    const isApproval = keepsDrafts(c) && all['status'] === 'approved' && !isApproved(row?.data ?? {});
    const changes = Object.entries(isApproval ? { ...row?.data, ...all } : all)
      .map(([field, after]): Change => ({ field, before: row?.data[field], after }))
      .filter((x) => (isApproval ? x.field !== 'status' : !same(x.before ?? null, x.after ?? null)))
      .filter((x) => !(isEmpty(x.before) && isEmpty(x.after)));
    if (changes.length === 0) return null;
    const where = nameOf(slug);
    const asks = isApproval
      ? `Do you approve this in ${where}?`
      : row === null
        ? `Shall I add this to ${where}?`
        : `Shall I change ${titleOf(c, row.data)} in ${where}?`;
    return {
      prompt: [asks, ...changes.map(lineOf)].join('\n'),
      labels: labelsOfRows(r, c, row === null ? [] : [row]),
    };
  }
  const rowOf = (r: Reader, c: Collection, all: Values): RowOf | null => {
    const id = new Keys(r, c).find(all);
    return id === null ? null : findRow(r, id);
  };

  /** The owner has read on a card what this puts there, and said yes: it is written as by their hand. */
  function writeAsked(
    t: Tx,
    c: Collection,
    ctx: ToolContext,
    w: { key: Values; values: Values; order: Order; labels: Labels; changeId: string },
  ): ToolResult {
    const { order, labels, changeId } = w;
    const all = checkedValues(c, { ...w.values, ...w.key });
    const row = rowOf(t, c, all);
    const today = todayOf(t, ctx.clock);
    const isDated = c.schema.fields.some((f) => f.name === 'as_of') && isEmpty(all['as_of']);
    const values =
      keepsDrafts(c) && all['status'] === 'approved' && isDated ? { ...w.values, as_of: today } : w.values;
    const { record, proposals, empty } = o.records().write(t, {
      ...{ space: ctx.space, collection: c.slug, changeId, runId: ctx.runId, deviceId: order.deviceId },
      ...{ origin: 'owner', labels, evidence: [wordOf(t, order, ctx.clock.now())] },
      ...(row === null
        ? { key: w.key, values }
        : { key: {}, values: { ...values, ...w.key }, recordId: row.id, rev: row.rev }),
    });
    const kept = findCollection(t, c.space, c.slug) ?? c;
    const now = findRow(t, record.id);
    const text =
      record.change === 'changed'
        ? changedLine(t, kept, record.id)
        : record.change === 'added'
          ? entryLine(kept, now?.data ?? all, { today })
          : null;
    if (text !== null) tellOrder(t, kept, ctx, { text, changeId, labels });
    return answer(
      {
        ...{ records: [{ ...record }], proposals, empty },
        ...(record.change === 'changed' ? { changes: changesOf(t, record.id).map(arrow) } : {}),
        ...(text === null ? {} : { shown: text, note: SHOWN }),
      },
      unionLabels(labelsOfRows(t, kept, now === null ? [] : [now]), labels),
    );
  }
  /** The newest are the ones that the owner says now. */
  function withPatterns(t: Tx, c: Collection, more: readonly Pattern[], ctx: ToolContext): Collection {
    const kept = (c.schema.capture ?? []).filter((x) => !more.some((p) => same(p as never, x as never)));
    const schema = { ...c.schema, capture: [...more, ...kept].slice(0, MOST_PATTERNS) };
    if (writeSchema(schema) === writeSchema(c.schema)) return c;
    o.files.put(t, {
      // Whose file it is does not change by this.
      ...{ space: c.space, slug: c.slug, schema, origin: originIn(t, c) ?? 'agent' },
      actor: { kind: 'bot', bot: ctx.bot, runId: ctx.runId },
    });
    return findCollection(t, c.space, c.slug) ?? c;
  }

  /** One row, and for an entry of a log the one line about it. */
  function writeOne(
    t: Tx,
    c: Collection,
    ctx: ToolContext,
    w: {
      key: Values;
      values: Values;
      source: string | undefined;
      /** All that was read in the picture that `source` names. */
      photo?: string | null;
      told: Told | null;
      order?: Order | null;
      /** The bot has given words of the owner that are no whole sentence of the message that this run answers. */
      isUnsure?: boolean;
      labels: Labels;
      changeId: string;
      isFirst: boolean;
    },
  ): ToolResult {
    const { labels, changeId, told, source, photo = null } = w;
    if (c.slug === FIGURES && (w.order != null || w.isUnsure === true)) {
      const done =
        w.order == null || source !== undefined ? 'waits' : figureBy(t, c, ctx, { ...w, order: w.order });
      if (done !== null && done !== 'waits') return done;
      if (done === 'waits') {
        // Nobody but the owner approves it, so it goes on its card.
        const { status, as_of: _, ...values } = w.values;
        void _;
        const isBare = Object.values(values).every(isEmpty);
        if (!isBare) return writeOne(t, c, ctx, { ...w, values, order: null, isUnsure: false });
        const row = status === undefined ? null : rowOf(t, c, checkedValues(c, w.key));
        if (row === null) return refuse('value', 'is needed: there is no such figure yet');
        return waitsFor(t, c, ctx, row, labels);
      }
    }
    const { order = null } = w;
    const [records, now] = [o.records(), ctx.clock.now()];
    const isEntry = isLog(c.schema) && isEmpty(w.key[MARK]) && isEmpty(w.values[MARK]);
    const { key, values } = isEntry
      ? filled(c, checkedValues(c, { ...w.key, ...w.values }), {
          ...{ today: todayOf(t, ctx.clock) },
          ...(told === null ? { kind: 'run', of: ctx.runId } : { kind: 'said', of: told.id }),
        })
      : w;
    const all = checkedValues(c, { ...key, ...values });
    const from = evidenceFor(t, o.blobs(), {
      ...{ collection: c, values: all, source, photo, order, runId: ctx.runId, labels, now },
    });
    const strange = order === null ? NOTHING_STRANGE : strangeIn(t, c, ctx, all);
    const odd = from.unsaid.find((f) => c.schema.key.includes(f));
    // A row that is there already is found by its number, and nothing is made up by that.
    if (odd !== undefined && (source !== undefined || new Keys(t, c).find(key) === null))
      refuse(odd, source === undefined ? NEEDS_SOURCE : (from.why[odd] ?? NEEDS_SOURCE));
    const said = Object.fromEntries(Object.entries(values).filter(([f]) => !from.unsaid.includes(f)));
    // What they approve now is true of today, unless they say of when.
    if (order !== null && c.slug !== FIGURES && keepsDrafts(c) && all['status'] === 'approved')
      if (c.schema.fields.some((f) => f.name === 'as_of') && isEmpty(all['as_of']))
        said['as_of'] = todayOf(t, ctx.clock);
    const file = from.evidence[0]?.document;
    if (file !== undefined && order === null) {
      const { threadId } = ctx;
      if (leftOutOf(t, c, { key: file.key, threadId, values: all }))
        return answer(
          { records: [], proposals: [], empty: [], note: LEFT_OUT },
          unionLabels(labelsOfRows(t, c, []), labels),
        );
    }
    const mail = c.slug === FIGURES && from.evidence[0]?.kind === 'mail';
    const keys = mail ? new Keys(t, c) : undefined;
    if (mail) {
      if (c.schema.key.some((f) => !same(key[f], all[f])))
        refuse('key', 'must be the same metric and period as the mail');
      if (source !== undefined) {
        if (rejectedMailFigure(t, c, ctx.threadId, source, all))
          return answer(
            { records: [], proposals: [], empty: [] },
            unionLabels(labelsOfRows(t, c, []), labels),
          );
        said['source'] = source;
      }
    }
    // A row that is all of their sentence is the owner's own, whoever wrote it down.
    const isTheirs = told !== null && isWhole(t, c, { told, row: all, at: now });
    // A figure out of a source is approved by the owner who has seen it, so it waits on its card.
    const isOrdered = order !== null && !(c.slug === FIGURES && source !== undefined);
    const byOrder =
      order === null || from.evidence.some((e) => e.ref === order.id) ? [] : [ownersWord(t, order.id, now)];
    const evidence = [...from.evidence, ...byOrder].map((e): Evidence =>
      e.kind === 'owner' && e.field !== undefined && strange.outside.includes(e.field)
        ? { kind: 'text', ref: ctx.runId, digest: '', observedAt: now, field: e.field }
        : e,
    );
    const { record, proposals, empty, older } = records.write(
      t,
      {
        ...{ space: ctx.space, collection: c.slug, key, values: said, changeId, runId: ctx.runId },
        ...(order === null ? {} : { order: order.id }),
        ...(isTheirs
          ? {
              ...{ origin: 'owner', said: told.id, labels: labelsOf(c) },
              evidence: [ownersWord(t, told.id, now)],
            }
          : {
              origin: from.origin,
              evidence,
              labels: mail ? { ...labels, untrusted: true } : labels,
            }),
      },
      {
        ...(isOrdered ? { isOrdered, unseen: strange.outside } : {}),
        ...(keys === undefined
          ? {}
          : {
              keys,
              together: keys.find(key) === null ? ['value', 'unit'] : ['value', 'unit', 'source'],
            }),
      },
    );
    if (isTheirs && older !== true) keptElsewhere(t, told.id);
    // It may be for few eyes since this row.
    const kept = findCollection(t, c.space, c.slug) ?? c;
    const nothing = [...empty, ...from.unsaid];
    const changed = record.change === 'changed' ? [findRow(t, record.id)].flatMap((x) => x ?? []) : [];
    const twice = record.change === 'added' ? perhapsThere(t, kept, record.id) : NO_TWIN;
    const isTold =
      record.change === 'added' && (isTheirs || (isEntry && ctx.attended && source === undefined));
    const line = isTold
      ? entryLine(c, findRow(t, record.id)?.data ?? all, { today: todayOf(t, ctx.clock), isFirst: w.isFirst })
      : null;
    const done =
      isOrdered && record.change === 'changed' ? changedLine(t, kept, record.id, strange.unsaid) : null;
    if (done !== null) tellOrder(t, kept, ctx, { text: done, changeId, labels });
    if (line !== null) {
      const said = { text: line, changeId, threadId: ctx.threadId, runId: ctx.runId };
      // The line holds what the row does, so it is no more to be trusted than the row.
      tellEntry(t, kept, { ...said, ...(isTheirs ? {} : { labels }) }, (...x) => records.rename(...x));
    }
    return {
      ...answer(
        {
          ...{ records: [{ ...record }], proposals, empty: nothing },
          ...(record.change === 'changed' ? { changes: changesOf(t, record.id).map(arrow) } : {}),
          ...(older === true ? { older: 'What stands there is newer, so nothing was written.' } : {}),
          ...(source === undefined && from.unsaid.length > 0
            ? { note: `Left empty: ${from.unsaid.join(', ')}. A number ${NEEDS_SOURCE}.` }
            : {}),
          ...(Object.keys(from.why).length === 0 ? {} : { leftEmpty: from.why }),
          ...(from.guessed.length === 0 ? {} : { guessed: from.guessed, sayIt: GUESSED }),
          ...((line ?? done) === null ? {} : { shown: line ?? done, note: SHOWN }),
          ...(twice.length === 0
            ? {}
            : { perhapsSame: twice.map(({ id, data }) => ({ id, data })), say: PERHAPS_SAME }),
        },
        unionLabels(labelsOfRows(t, c, [...twice, ...changed]), labels),
      ),
      ...(line !== null && isTheirs && nothing.length + proposals.length === 0
        ? { ends: true as const }
        : {}),
    };
  }

  function remove(a: JsonObject, ctx: ToolContext, answers: readonly string[] = []): ToolResult {
    const slug = textOf(a['collection']);
    const { labels } = o.labels().read(ctx.threadId);
    const recordId = textOf(a['recordId']);
    const question = (r: Reader): Question | null => {
      const [c, row] = [findCollection(r, ctx.space, slug), findRow(r, recordId)];
      return c === null || row === null
        ? null
        : {
            prompt: `Shall I remove ${titleOf(c, row.data)} from ${nameOf(slug)}?`,
            labels: labelsOfRows(r, c, [row]),
          };
    };
    const work = (t: Tx, order: Order | null): ToolResult => {
      const c = requireSight(t, findCollection(t, ctx.space, slug), slug, ctx.bot);
      requireRight(t, c, ctx.bot);
      const { origin, evidence } = evidenceFor(t, o.blobs(), {
        ...{ collection: c, values: {}, source: undefined, runId: ctx.runId, labels, now: ctx.clock.now() },
      });
      const changeId = o.records().newChange();
      const row = findRow(t, recordId);
      // Nobody has told the bot to. It goes at once all the same when something from outside is read here: the owner reads
      // which row it was, whoever wrote it, and one tap brings it back (R-709). Where the bot gives words that are not
      // theirs, they are asked first about a row that they wrote.
      const isTold = order === null && labels.untrusted;
      const more =
        order === null || evidence.some((e) => e.ref === order.id) ? [] : [wordOf(t, order, ctx.clock.now())];
      o.records().remove(
        t,
        c,
        { recordId, origin, evidence: [...evidence, ...more], labels, runId: ctx.runId, changeId },
        order === null ? { isTold: isTold && a['said'] === undefined } : { isOrdered: true },
      );
      if (isTold) {
        const title = titleOf(c, row?.data ?? {});
        const text = `“${outsideName(title)}” was taken out of ${nameOf(c.slug)} while something from outside was being read.`;
        tell(t, c, { text, changeId, ctx, canFollow: false });
      }
      if (order === null || row === null) return answer({ ok: true }, labelsOfRows(t, c, []));
      const text = `Removed from ${nameOf(c.slug)}: ${titleOf(c, row.data)}.`;
      tellOrder(t, c, ctx, { text, changeId, labels: unionLabels(labels, row.labels) });
      return answer({ ok: true, shown: text, note: SHOWN }, unionLabels(labelsOfRows(t, c, [row]), labels));
    };
    return orAskThem(a, ctx, answers, { labels: unionLabels(ofSpace(ctx, slug), labels), work, question });
  }

  /**
   * Does what the owner tells the bot in the message that this run answers. Where the bot gives other words for something
   * that only the owner decides, they are asked on a card what it would do, and their yes does it.
   */
  function orAskThem(
    a: JsonObject,
    ctx: ToolContext,
    answers: readonly string[],
    w: {
      labels: Labels;
      work: (t: Tx, order: Order | null) => ToolResult;
      question: (r: Reader) => Question | null;
    },
  ): ToolResult {
    const said = a['said'];
    const order = said === undefined ? null : read((r) => orderIn(r, ctx.runId, textOf(said)));
    try {
      return ctx.commit((t) => w.work(t, order));
    } catch (e) {
      const reason = e instanceof XinuError ? textOf(e.details?.['reason']) : '';
      const isTheirs = reason === UNSEEN || (order === null && THEIRS_TO_SAY.has(reason));
      const asks = said !== undefined && isTheirs ? read(w.question) : null;
      if (asks === null) throw e;
      const labels = unionLabels(w.labels, asks.labels);
      return orAsk(ctx, labels, () =>
        ctx.commit((t) => {
          const got = answeredOn(t, ctx.runId, answers, asks.prompt);
          if (got === null) throw new AskFirst(asks.prompt, [YES, NO]);
          const { id, deviceId } = got;
          if (got.answer !== YES)
            return answer(
              { status: 'cancelled', note: 'The owner said no, so nothing was changed. Do not ask again.' },
              labels,
            );
          if (isDoneBy(t, ctx.runId, id))
            return answer({ status: 'done', note: 'This is done already, by their yes.' }, labels);
          return w.work(t, { id, words: '', deviceId, card: id });
        }),
      );
    }
  }
  /** One yes writes once, however often the bot calls. */
  const isDoneBy = (r: Reader, runId: string, card: string): boolean =>
    r
      .prepare('SELECT 1 AS n FROM record_history WHERE run_id = ? AND instr(evidence, ?) > 0 LIMIT 1')
      .get([runId, sha256Hex(card)]) !== undefined;

  /** What of an order the owner has not said themselves, and what of that came from outside. */
  function strangeIn(t: Tx, c: Collection, ctx: ToolContext, all: Values): typeof NOTHING_STRANGE {
    const words = askedBy(t, ctx.runId)
      .flatMap((m) => (m.isTheirs ? [m.words] : []))
      .join('\n');
    const isApproval = c.slug !== FIGURES && keepsDrafts(c) && all['status'] === 'approved';
    const row = isApproval ? rowOf(t, c, all) : null;
    const { status: _, ...values } = { ...row?.data, ...all };
    void _;
    const got = unsaidIn(t, o.blobs(), { threadId: ctx.threadId, words, collection: c, values });
    const isRead = (f: string): boolean =>
      got.outside.includes(f) ||
      (row?.labels.untrusted === true && same(row.data[f] ?? null, values[f] ?? null));
    if (
      isApproval &&
      !isApproved(row?.data ?? {}) &&
      got.unsaid.some((f) => !c.schema.owner_only.includes(f) && isRead(f))
    )
      throw new XinuError('policy_blocked', 'the owner has not seen yet what stands there', {
        reason: UNSEEN,
      });
    return got;
  }
  /** One line with an Undo about what a bot has done by the word of the owner. */
  function tellOrder(
    t: Tx,
    c: Collection,
    ctx: ToolContext,
    w: { text: string; changeId: string; labels: Labels },
  ): void {
    tell(t, c, { ...w, ctx, canFollow: false });
  }
  /** It names the figure as it is told from now on. */
  const approvedLine = (c: Collection, data: Values): string =>
    `Approved in ${nameOf(c.slug)}: ${titleOf(c, data)}, ${[data['value'], data['unit']].flatMap((v) => (isEmpty(v) ? [] : [shown(v)])).join(' ')}.`;
  /** `unsaid`: fields whose values the owner has not said themselves. They read all of them. */
  function changedLine(t: Tx, c: Collection, id: string, unsaid: readonly string[] = []): string | null {
    const [row, all] = [findRow(t, id), changesOf(t, id)];
    if (row === null || all.length === 0) return null;
    const [first, rest] = [true, false].map((is) => all.filter((x) => unsaid.includes(x.field) === is));
    const named = [...(first ?? []), ...(rest ?? [])]
      .slice(0, Math.max(MOST_NAMED, first?.length ?? 0))
      .map(arrow);
    const more = all.length - named.length;
    return `Changed in ${nameOf(c.slug)}, ${titleOf(c, row.data)}: ${named.join('; ')}${more > 0 ? `; and ${more} more` : ''}.`;
  }

  /** The figure stays as it is, and the owner has it before them on its card. */
  function waitsFor(t: Tx, c: Collection, ctx: ToolContext, row: RowOf, labels: Labels): ToolResult {
    const record = { id: row.id, rev: row.rev, change: 'unchanged' };
    const cards = isApproved(row.data)
      ? offeredOf(t, o.proposals(), row).cards
      : waitingCards(t, o.proposals(), c, row, { runId: ctx.runId });
    return answer(
      {
        ...{ records: [record], proposals: cards, empty: [] },
        ...(cards.length === 0 ? {} : { note: ON_ITS_CARD }),
      },
      unionLabels(labelsOfRows(t, c, [row]), labels),
    );
  }

  /**
   * The owner says that a figure is approved, or corrects one that is. Null: they say neither, and it is written as every
   * other draft. `waits`: it goes on its card, as its amount is another one than in their words, or came from outside and
   * does not stand there.
   */
  function figureBy(
    t: Tx,
    c: Collection,
    ctx: ToolContext,
    w: { key: Values; values: Values; order: Order; labels: Labels; changeId: string },
  ): ToolResult | 'waits' | null {
    const { key, order, labels, changeId } = w;
    const { status, ...values } = checkedValues(c, w.values);
    const keys = new Keys(t, c);
    const id = keys.find({ ...values, ...key });
    const there = id === null ? null : findRow(t, id);
    const isCorrected =
      there !== null && isApproved(there.data) && ['value', 'unit'].some((f) => f in values);
    if (status !== 'approved' && (status !== undefined || !isCorrected)) return null;
    const others = Object.fromEntries(
      Object.entries(values).filter(
        ([f, v]) => !isEmpty(v) && !same(v, there?.data[f] ?? null) && !(f in key),
      ),
    );
    const words = askedBy(t, ctx.runId)
      .flatMap((m) => (m.isTheirs ? [m.words] : []))
      .join('\n');
    const field = c.schema.fields.find((f) => f.name === 'value');
    const isSaid = (v: Json | undefined): boolean =>
      field === undefined || isEmpty(v) || standsIn(words, c, field, v ?? null);
    if (!isSaid(others['value'])) return 'waits';
    if (there !== null && others['value'] === undefined) {
      const { cards, value, isFromOutside } = offeredOf(t, o.proposals(), there);
      if (cards.length > 1 || (isFromOutside && !isSaid(value))) return 'waits';
    }
    const owner = ownersWord(t, order.id, ctx.clock.now());
    const today = todayOf(t, ctx.clock);
    const by = { ...{ space: ctx.space, collection: c.slug, changeId }, deviceId: order.deviceId } as const;
    const row =
      there ??
      findRow(
        t,
        o.records().write(t, { ...by, key, values: others, origin: 'owner', labels, evidence: [owner] })
          .record.id,
      );
    if (row === null) return null;
    const record = approveByOrder(t, o.proposals(), o.records(), c, row, {
      ...{ values: there === null ? {} : others, deviceId: order.deviceId, owner, today, changeId },
    });
    const wasApproved = there !== null && isApproved(there.data);
    const text =
      record.change === 'unchanged'
        ? null
        : wasApproved
          ? changedLine(t, c, record.id)
          : approvedLine(c, findRow(t, record.id)?.data ?? row.data);
    if (text !== null) tellOrder(t, c, ctx, { text, changeId, labels: unionLabels(labels, row.labels) });
    return answer(
      {
        ...{ records: [{ ...record }], proposals: [], empty: [], approved: true },
        ...(text === null ? {} : { shown: text, note: SHOWN }),
      },
      unionLabels(labelsOfRows(t, c, [row]), labels),
    );
  }

  function defineOne(a: JsonObject, ctx: ToolContext): ToolResult {
    const { labels } = o.labels().read(ctx.threadId);
    const { row: first, capture, ...rest } = a;
    const row = first as Values | undefined;
    const slug = textOf(a['collection']);
    return ctx.commit((t) =>
      t.savepoint(() => {
        const words = askedBy(t, ctx.runId).flatMap((m) => (m.isTheirs ? [m.words] : []));
        const there = findCollection(t, ctx.space, slug);
        const told = toldIn(t, { ...ctx, labels });
        const changeId = o.records().newChange();
        const wanted = rest as unknown as Wanted;
        const asked = row === undefined ? wanted : withRow(wanted, there?.schema ?? null);
        const got = define(t, o, asked, {
          ...{ bot: ctx.bot, space: ctx.space, threadId: ctx.threadId, runId: ctx.runId, labels },
          sentence: words.length === 0 ? null : words.join('\n'),
          ...(row === undefined
            ? {}
            : {
                madeBy: changeId,
                proves: (schema: Schema) => {
                  const c = { space: ctx.space, slug, schema };
                  const at = ctx.clock.now();
                  return provenBy(t, c, { given: capture, told, row: checkedValues(c, row), at });
                },
              }),
        });
        const c = row === undefined || got.state !== 'in_force' ? null : findCollection(t, ctx.space, slug);
        if (row !== undefined && c !== null && got.template === undefined)
          return writeOne(t, c, ctx, {
            ...{ key: {}, values: row, source: undefined, told, labels, changeId, isFirst: there === null },
          });
        const left = row === undefined ? {} : { note: 'The row is not written yet: write it with upsert.' };
        return answer({ ...got, ...left }, unionLabels(ofSpace(ctx, slug), labels));
      }),
    );
  }

  /** Only answers to the cards of this call count, even when another call asked the same question. */
  const answeredOn = (
    t: Tx,
    runId: string,
    asked: readonly string[],
    prompt: string,
  ): { id: string; answer: string; deviceId: string } | null => {
    if (asked.length === 0) return null;
    const card = t
      .prepare(
        `SELECT c.id, c.resolved_by, c.body ->> 'answer' AS answer FROM cards c JOIN devices d ON d.id = c.resolved_by
         WHERE c.run_id = ? AND c.id IN (SELECT value FROM json_each(?)) AND c.kind = 'question'
           AND c.state = 'resolved' AND c.created_by = 'bot' AND d.is_owners = 1
           AND c.body ->> 'prompt' = ? ORDER BY c.rowid DESC LIMIT 1`,
      )
      .get([runId, JSON.stringify(asked), t.clean(prompt, threadOfRun(t, runId))]);
    return typeof card?.['answer'] === 'string'
      ? { id: String(card['id']), answer: card['answer'], deviceId: String(card['resolved_by']) }
      : null;
  };
  /** Asks about one figure and its period once: what was answered in this run holds, and an open question is enough. */
  function queryOrAsk(a: JsonObject, ctx: ToolContext): ToolResult {
    const labels = ofSpace(ctx, textOf(a['collection']));
    return orAsk(ctx, labels, () => {
      try {
        return queryRows(a, ctx);
      } catch (e) {
        if (!(e instanceof NoFigure)) throw e;
        const { runId, threadId, space } = ctx;
        const about = { space, threadId, what: e.what };
        const note = o.store().tx((t) => {
          const said = answerFor(t, { ...about, runId });
          if (said === CHECK)
            return 'Nobody has approved this figure yet, and the owner knows. Do not ask again.';
          if (said !== null) return LEAVE_OUT;
          return openQuestion(t, about) === null
            ? null
            : 'Nobody has approved this figure yet, and the owner already has a question about it. Do not ask again.';
        });
        if (note === null) throw e;
        return answer({ records: [], total: 0, note }, labels);
      }
    });
  }
  /** A file that can be read in two ways waits for the one word of the owner, and then goes in. */
  function orAsk(ctx: ToolContext, labels: Labels, work: () => ToolResult): ToolResult {
    try {
      return work();
    } catch (e) {
      if (!(e instanceof AskFirst)) throw e;
      const body = { prompt: e.prompt, options: [...e.options], allowFreeText: false };
      const cardId = ctx.cards.create('question', body, labels);
      return {
        ...answer({ status: 'waiting', cardId }, labels),
        wait: forAnswer(ctx, cardId),
      };
    }
  }

  async function readFill(a: JsonObject, ctx: ToolContext) {
    const slug = textOf(a['collection']);
    const source = a['source'] as string | Given;
    const { labels: before } = o.labels().read(ctx.threadId);
    const asked = read((r) => askedBy(r, ctx.runId)).filter((m) => m.isTheirs);
    // Whoever may not write is told so before a file is read.
    read((r) => {
      const c = findCollection(r, ctx.space, slug);
      if (c !== null) requireRight(r, requireSight(r, c, slug, ctx.bot), ctx.bot);
      else if (o.files.template(slug) === null) requireSight(r, null, slug, ctx.bot);
    });
    const table = a['table'] as TableRef | undefined;
    const columns = (a['columns'] ?? {}) as Record<string, string>;
    const every = (a['every'] ?? {}) as Values;
    const keeper = o.keepers.ifThere(slug);
    if (keeper === null && Object.keys(every).length > 0)
      refuse('every', 'is for the trackers of money. Here a column has to hold it');
    const ask = {
      ...{ most: MOST_ROWS, ...(table === undefined ? {} : { table }) },
      ...(keeper === null ? {} : { names: [...keeper.names(slug), ...Object.keys(columns)] }),
    };
    const isPasted = source === PASTED;
    const pasted = isPasted ? pastedIn(asked) : null;
    if (isPasted && pasted === null) refuse('source', 'is "pasted", and the owner has pasted nothing here');
    const got =
      pasted === null
        ? await (await o.workbooks()).rows(placeIn(source), ask, ctx)
        : await readPasted(Buffer.from(pasted), before, ask, ctx);
    if ('fault' in got) {
      const { code, message } = got.fault;
      const fault: ToolResult = {
        ...got.known,
        isError: true,
        content: [{ type: 'text', text: `${code}: ${message}` }],
      };
      return { fault };
    }
    const { known, tag } = got;
    // Giving it with the message that asks for it is the owner's yes to what it holds.
    const isGiven =
      isPasted || asked.some((m) => m.blocks.some((b) => b.type === 'attachment' && b.blob === tag));
    const isOfOwner = isGiven || known.labels.ownFiles === true || known.origin === 'imported';
    if (keeper !== null && (asked.length === 0 || !(isOfOwner || known.origin === 'owner')))
      throw new XinuError(
        'policy_blocked',
        'only a file that the owner gave, or one in a folder that they opened, fills this tracker, and only when they ask',
        { reason: 'not_given' },
      );
    const words = asked.map((m) => m.words).join('\n');
    const keptAt = (r: Tx, collection: Collection, answers: readonly string[] = []) =>
      keeper?.list(r, {
        ...{ collection, table: got.table, columns, every, words },
        answered: (prompt) => answeredOn(r, ctx.runId, answers, prompt)?.answer ?? null,
      });
    return { slug, got, keeper, columns, table, asked, isGiven, isPasted, keptAt };
  }

  /** Only a file that may replace other rows needs a look before policy. */
  async function fillDeletes(a: JsonObject, ctx: ToolContext): Promise<boolean> {
    const slug = textOf(a['collection']);
    const other = o.keepers.ifThere(slug)?.replaces(slug);
    if (other == null || read((r) => staysInside(r, ctx.threadId))) return false;
    if (read((r) => countRows(r, { space: ctx.space, slug: other })) === 0) return false;
    const file = await readFill(a, ctx);
    if (file.fault !== undefined) return false;
    return o.store().tx((r) => {
      const c = findCollection(r, ctx.space, slug);
      if (c === null) return true;
      try {
        return (file.keptAt(r, c)?.also ?? []).some(({ collection, gone = [] }) => {
          const part = findCollection(r, ctx.space, collection);
          return part !== null && rowsToDrop(r, part, gone).length > 0;
        });
      } catch (e) {
        // A question about the file has to be settled before it can be read as a replacement.
        if (e instanceof AskFirst) return true;
        throw e;
      }
    });
  }

  async function fill(a: JsonObject, ctx: ToolContext, answers: readonly string[] = []): Promise<ToolResult> {
    const file = await readFill(a, ctx);
    if (file.fault !== undefined) return file.fault;
    const { slug, got, keeper, columns, table, asked, isGiven, isPasted, keptAt } = file;
    const { known, tag } = got;
    const labels = unionLabels(o.labels().read(ctx.threadId).labels, {
      ...known.labels,
      untrusted: known.labels.untrusted || known.origin === 'untrusted',
    });
    const shut = unionLabels(labels, ofSpace(ctx, slug));
    const online = keeper === null ? got.online : undefined;
    const who = online === undefined ? undefined : await o.links()?.who(ctx.space, online, ctx.signal);
    // The trackers of one part get their new fields together, as one file can fill several of them.
    const part = keeper === null ? undefined : o.files.template(slug)?.keptBy;
    const kin = part === undefined ? [] : o.files.templates.filter((x) => x.keptBy === part);
    const lacking = new Map(
      await Promise.all(kin.map(async (x) => [x.slug, await o.files.lacking(ctx.space, x.slug)] as const)),
    );
    const complete = (t: Tx): void => {
      for (const [name, fields] of lacking) {
        const there = findCollection(t, ctx.space, name);
        if (there?.schema.writers.includes(ctx.bot) === true) o.files.complete(t, there, fields);
      }
    };
    const work = (t: Tx): ToolResult =>
      t.savepoint(() => {
        const records = o.records();
        const changeId = records.newChange();
        const old = requireSight(
          t,
          records.collectionFor(t, { space: ctx.space, slug, changeId, runId: ctx.runId }),
          ...([slug, ctx.bot] as const),
        );
        requireRight(t, old, ctx.bot);
        complete(t);
        const c = findCollection(t, ctx.space, slug) ?? old;
        const kept = keptAt(t, c, answers);
        const { list, unmapped } =
          kept === undefined ? plainList(c, got.table, columns) : { list: kept, ...kept };
        const from = {
          ...{ tag, given: isGiven, labels, changeId, runId: ctx.runId },
          ...{ asked: asked.at(-1)?.id ?? null, now: ctx.clock.now() },
        };
        const done = fillRows(t, records, c, { ...from, list });
        const proposal = askOwner(t, o.proposals(), c, done.asks, { runId: ctx.runId });
        const proposals = proposal === null ? done.proposals : [...done.proposals, proposal];
        let isDone = done.written + done.changed > 0;
        for (const { collection, list: more, gone = [] } of kept?.also ?? []) {
          const other = requireSight(
            t,
            records.collectionFor(t, { space: ctx.space, slug: collection, changeId, runId: ctx.runId }),
            ...([collection, ctx.bot] as const),
          );
          requireRight(t, other, ctx.bot);
          const and = fillRows(t, records, other, { ...from, list: more });
          const ids = rowsToDrop(t, other, gone);
          // Another import or a change of file since the decision must not turn an addition into a deletion.
          if (ids.length > 0 && ctx.judgedDeletion !== true)
            throw new XinuError(
              'conflict',
              'The list has changed. Nothing was written. Try the import again.',
            );
          const dropped = dropRows(t, records, other, { ...from, ids });
          isDone ||= and.written + and.changed + dropped > 0;
          proposals.push(
            ...and.proposals,
            ...[askOwner(t, o.proposals(), other, and.asks, { runId: ctx.runId })].flatMap((p) => p ?? []),
          );
        }
        const text = wordsOf(c, done, kept?.says ?? (isPasted ? 'the list' : 'the file'), kept !== undefined);
        // A list out of the owner's own file can be kept in step with it. What the bot named itself is no part of a sheet.
        const place = kept === undefined && known.labels.ownFiles === true ? got.place : undefined;
        const at = place ?? (who === 'only_owner' ? online : undefined);
        const links = c.schema.writers.length === 0 ? null : o.links();
        const canFollow = at !== undefined && links !== null && links.of(t, c.space, c.slug) === null;
        // It may be for few eyes since this list.
        const notice = isDone
          ? tell(t, findCollection(t, c.space, c.slug) ?? c, { text, changeId, ctx, canFollow })
          : null;
        if (canFollow || online !== undefined)
          links?.remember(t, {
            ...{
              space: c.space,
              collection: c.slug,
              place: at ?? (who === 'named' ? online : undefined) ?? null,
              isShared: at === undefined && who === 'named',
              asked: table,
              found: got.table.id,
              tag,
            },
            ...{ columns: columnsOf(c, got.table, columns), change: isDone ? (notice ?? changeId) : null },
          });
        const { written, changed, unchanged, leftOut, emptied } = done;
        return answer(
          {
            ...{ written, changed, unchanged, leftOut, emptied },
            proposals,
            undo: notice ?? (isDone ? changeId : ''),
            ...(unmapped.length === 0 ? {} : { unmapped }),
            says: text,
            ...(isReceipts(c) ? perhapsTwice(t, c) : {}),
          },
          unionLabels(labels, labelsOfRows(t, c, [])),
        );
      });
    return orAsk(ctx, shut, () => ctx.commit(work));
  }
  async function readPasted(
    text: Buffer,
    labels: Labels,
    ask: { most: number; table?: TableRef },
    ctx: ToolContext,
  ): ReturnType<Workbooks['rows']> {
    const known = { origin: 'imported', labels: unionLabels(labels, { ...NONE, untrusted: true }) } as const;
    return (await o.workbooks()).rows({ text, known }, { ...ask, separator: separatorOf(text) }, ctx);
  }
  /** The line of the owner with its Undo. From then on the change goes by the name of that card. */
  function tell(
    t: Tx,
    c: Collection,
    w: { text: string; changeId: string; ctx: ToolContext; canFollow: boolean; labels?: Labels },
  ): string | null {
    const card = putNotice(t, {
      ...{ code: FILLED, text: w.text },
      actions: w.canFollow ? ['undo', 'follow', 'ack'] : ['undo', 'ack'],
      labels: unionLabels({ ...NONE, spaces: [c.space], private: c.schema.private }, w.labels ?? NONE),
      ...{ threadId: w.ctx.threadId, runId: w.ctx.runId },
    });
    if (card !== null) o.records().rename(t, w.changeId, card);
    return card;
  }

  return {
    name: 'tracker',
    description:
      'Typed tables that the owner sees, corrects and undoes: people, trips, payments, any list. Begin with list. Give source for a value from a mail, a page or a file. When the owner says that something happened, write it down with one define with row, or upsert, and ask nothing. When they say a number that they want to reach, set an aim, after a define where no tracker counts it yet. For a file or a pasted list use fill and copy nothing.',
    load: 'deferred',
    feature: 'trackers',
    operations: {
      list: { schema: object({}, []), effect: 'read', labels: 'per_result' },
      query: {
        schema: object(
          {
            ...{ collection: COLLECTION, where: WHERE, sort: SORT, fields: list(TEXT, 40) },
            includeDraft: { type: 'boolean', description: 'also what the owner has not approved' },
            ids: {
              ...(list(TEXT, MOST_IDS) as JsonObject),
              description: 'only these rows. Each query has the sums of all rows that fit, made by code',
            },
            oneSumIn: {
              ...{ type: 'string', pattern: '^[A-Za-z]{3}$' },
              description:
                'a currency, only when the owner asks for one sum over several: code converts at the rates of the day and names them. Else say one sum for each currency',
            },
            ...{ limit: { type: 'integer', minimum: 1, maximum: 100 }, after: TEXT },
          },
          ['collection'],
        ),
        ...{ effect: 'read', labels: 'per_result', waits: true },
      },
      upsert: {
        schema: object(
          {
            collection: COLLECTION,
            ...{ key: { type: 'object' }, values: { type: 'object', description: 'null clears a field' } },
            source: {
              ...TEXT,
              minLength: 3,
              maxLength: 500,
              description: 'id or address from a result, or the file of a photo',
            },
            extractor: {
              ...{ type: 'string', enum: ['pipeline', 'booking'] },
              description: 'only in a run that names its items, with source the no of one and nothing else',
            },
            ...{ said: SAID, capture: CAPTURE },
          },
          ['collection'],
        ),
        ...{ effect: 'internal_write', deletes: 'by_call', labels: 'per_result', timeoutMs: EXTRACT_MS },
      },
      remove: {
        schema: object(
          { collection: COLLECTION, recordId: TEXT, reason: { ...TEXT, maxLength: MOST_REASON }, said: SAID },
          ['collection', 'recordId', 'reason'],
        ),
        ...{ effect: 'internal_write', deletes: true, labels: 'per_result' },
      },
      define: {
        schema: object(
          {
            ...{ collection: COLLECTION, fields: list(FIELD, 40), key: list(TEXT, 40) },
            ...{ protected: list(TEXT, 40), private: { type: 'boolean' } },
            views: list(
              object({ name: TEXT, columns: list(TEXT, 40), where: WHERE, sort: SORT }, ['name', 'columns']),
              20,
            ),
            row: {
              type: 'object',
              description:
                'the first entry of a log of what happens. Leave key out then: each entry is its own row',
            },
            capture: CAPTURE,
            ends: {
              type: 'object',
              description:
                'when the owner names an end: {on: day} or {goal: {field, op: gte|lte, value}}; else leave it out',
            },
          },
          ['collection', 'fields'],
        ),
        ...{ effect: 'internal_write', deletes: false, labels: 'per_result' },
      },
      fill: {
        schema: object(
          {
            collection: COLLECTION,
            source: {
              anyOf: [
                { ...TEXT, minLength: 1, maxLength: 4096 },
                object({ fileId: { ...TEXT, maxLength: 2048 }, account: TEXT }, ['fileId']),
              ],
              description: 'path, digest, "pasted", or {fileId, account} of a sheet online as in `sheet`',
            },
            columns: {
              ...{ type: 'object', additionalProperties: TEXT },
              description: 'column to field, only where the names differ; "" leaves a column out',
            },
            table: {
              anyOf: [
                { ...TEXT, maxLength: 400 },
                object(
                  { sheet: TEXT, range: TEXT, headerRows: { type: 'integer', minimum: 0, maximum: 5 } },
                  [...['sheet', 'range', 'headerRows']],
                ),
              ],
              description: 'as in `sheet`, when there are several',
            },
            every: {
              type: 'object',
              description:
                'money trackers only: account, as_of or currency of every line, when the owner says it and the file does not',
            },
          },
          ['collection', 'source'],
        ),
        ...{ effect: 'internal_write', deletes: 'by_call', labels: 'per_result', timeoutMs: FILL_MS },
      },
      aim: {
        schema: object(
          {
            collection: COLLECTION,
            goal: { type: 'number', description: 'the number that the owner says, as they say it' },
            unit: { ...TEXT, maxLength: 20, description: 'only when they say one: km, hours, pages' },
            counts: {
              ...{ type: 'string', enum: [...COUNTS] },
              description:
                'entries: how many rows. sum: what field adds up to. now: the newest figure, or all accounts together. more, less: so much above or below where it stands now',
            },
            ...{ field: TEXT, where: WHERE },
            every: { type: 'string', enum: [...EVERY], description: 'when it begins anew: "3 times a week"' },
            until: {
              ...{ ...TEXT, maxLength: 20 },
              description:
                'the last day: 2027-06-30, this_year, next_month, month:6, weekday:5, "in:3 months". Reckon no day yourself. None when they name no time',
            },
            words: {
              ...object({ number: TEXT, time: TEXT }, []),
              description: 'their words for the number with its unit and for the time, letter for letter',
            },
            aim: {
              ...{ type: 'integer', minimum: 1 },
              description: 'the one that is changed, with only what is new, or dropped',
            },
            drop: { type: 'boolean' },
          },
          [],
        ),
        ...{ effect: 'internal_write', deletes: 'by_call', labels: 'per_result' },
      },
      // After a fill from a sheet of the owner: the tracker stays as that sheet is, until they end it.
      link: {
        schema: object(
          {
            ...{ collection: COLLECTION, said: SAID },
            goes: {
              ...{ type: 'string', enum: ['in', 'both'] },
              description:
                'both only when the owner wants what changes in the tracker written into their sheet too, with said; in when they do not want that; else leave it out',
            },
          },
          ['collection'],
        ),
        ...LINKS,
      },
      unlink: { schema: object({ collection: COLLECTION }, ['collection']), ...LINKS },
    },
    notYet: {
      private_chat: {
        kind: 'not_allowed',
        what: 'This chat is private to one of your devices, so nothing said here is kept outside it.',
        nearest: 'Say it in another chat to have it kept.',
      },
    },
    async run(op, given, ctx) {
      const a = given as JsonObject;
      if (op === 'list') return listAll(ctx);
      if (op === 'query') return a['oneSumIn'] === undefined ? queryOrAsk(a, ctx) : withOneSum(a, ctx);
      if (read((r) => staysInside(r, ctx.threadId)))
        return { ...answer({}, ofSpace(ctx, textOf(a['collection']))), notYet: 'private_chat' };
      switch (op) {
        case 'upsert':
          return a['extractor'] === undefined ? upsert(a, ctx) : extract(a, ctx);
        case 'remove':
          return remove(a, ctx);
        case 'define':
          return defineOne(a, ctx);
        case 'fill':
          return fill(a, ctx);
        case 'aim':
          return aim(a, ctx);
        case 'link':
        case 'unlink':
          return linkOrNot(op, a, ctx);
        default:
          throw new XinuError('unsupported', 'the tracker has no such operation');
      }
    },
    async resume(op, given, ctx, end: WaitEnd) {
      const { by, wait, asked } = end;
      if (op === 'query' && (given as JsonObject)['oneSumIn'] !== undefined)
        return withOneSum(given as JsonObject, ctx, end);
      const slug = textOf((given as JsonObject)['collection']);
      const isOrder = op === 'upsert' || op === 'remove' || op === 'link';
      if (op !== 'fill' && op !== 'query' && !isOrder)
        throw new XinuError('unsupported', 'nothing else here waits for an answer');
      if (by === 'answer') {
        if (op === 'upsert') return upsert(given as JsonObject, ctx, asked);
        if (op === 'remove') return remove(given as JsonObject, ctx, asked);
        if (op === 'link') return linkOrNot(op, given as JsonObject, ctx, asked);
        if (op === 'fill') return fill(given as JsonObject, ctx, asked);
        const reply = read((r) =>
          r
            .prepare("SELECT body ->> 'answer' AS answer FROM cards WHERE id = ? AND state = 'resolved'")
            .get([cardOf(wait) ?? '']),
        );
        if (reply?.['answer'] === CHECK) return queryRows(given as JsonObject, ctx, false);
        return answer({ records: [], total: 0, note: LEAVE_OUT }, ofSpace(ctx, slug));
      }
      const wasOpen = o.store().tx((t) => {
        const open = t
          .prepare("SELECT id FROM cards WHERE id = ? AND state = 'open'")
          .get([cardOf(wait) ?? '']);
        if (open !== undefined)
          t.updateCard(String(open['id']), { state: by === 'expired' ? 'expired' : 'superseded' });
        return open !== undefined;
      });
      // The figure was approved while the question stood, which has closed it (`wakeWaiting`).
      if (op === 'query' && by === 'expired' && !wasOpen) return queryRows(given as JsonObject, ctx, false);
      const note =
        op === 'query'
          ? LEAVE_OUT
          : isOrder
            ? 'The owner did not answer the card, so nothing was changed.'
            : 'The owner did not say how the days of this file are read, so nothing was written.';
      return answer({ status: 'cancelled', note }, ofSpace(ctx, slug));
    },
    async facts(op, given, ctx) {
      const a = given as JsonObject;
      const about = read((r): { target: JsonObject; removed: number } => {
        const target = { collection: textOf(a['collection']) };
        if (op !== 'remove') return { target, removed: 0 };
        const row = findRow(r, textOf(a['recordId']));
        const c = findCollection(r, ctx.space, target.collection);
        const isThere = row !== null && c !== null && row.space === c.space && row.collection === c.slug;
        const n = r
          .prepare("SELECT count(*) AS n FROM record_history WHERE run_id = ? AND after = 'null'")
          .get([ctx.runId])?.['n'];
        return {
          target: isThere && maySee(r, c, ctx.bot) ? { ...target, row: titleOf(c, row.data) } : target,
          removed: Number(n ?? 0),
        };
      });
      return Promise.resolve({
        ...{ subject: null, account: null, machine: 'host', target: about.target },
        risks: op === 'remove' && about.removed >= BULK ? ['bulk_trash' as const] : [],
        ...(op === 'fill' ? { deletes: await fillDeletes(a, ctx) } : {}),
        ...(op === 'aim' ? { deletes: a['drop'] === true } : {}),
        ...(op === 'upsert' ? { deletes: Object.values(a['values'] ?? {}).includes(null) } : {}),
        payload: bytes(JSON.stringify(a)),
      });
    },
    summary: (op) => SUMMARY[op] ?? 'Looking at a tracker',
  };
}
const SUMMARY: Readonly<Record<string, string>> = {
  ...{ list: 'Looking which trackers there are', query: 'Looking at a tracker' },
  ...{ upsert: 'Writing into a tracker', remove: 'Taking a row out of a tracker' },
  ...{ define: 'Setting up a tracker', fill: 'Filling a tracker from a list' },
  aim: 'Looking after an aim',
  ...{ link: 'Keeping a tracker in step with a sheet', unlink: 'Ending that a tracker follows a sheet' },
};

const some = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
const plainList = (
  c: Collection,
  table: WholeTable,
  columns: Readonly<Record<string, string>>,
): { list: List; unmapped: string[] } => {
  const { fields, unmapped } = mapped(c, table.columns, columns);
  return { list: listOf(c, table, fields), unmapped };
};
/** A link to a sheet online says which file it is as well as its id does. */
const placeIn = (source: string | Given): DocSource =>
  typeof source !== 'string'
    ? fileOf(source)
    : /^https:\/\//iu.test(source.trim())
      ? { fileId: source }
      : source;
/** Which column of a file went into which field. */
const columnsOf = (
  c: Collection,
  table: WholeTable,
  given: Readonly<Record<string, string>>,
): Record<string, string> => {
  const { fields } = mapped(c, table.columns, given);
  return Object.fromEntries(
    table.columns.flatMap((x, i) => (fields[i] == null ? [] : [[x, fields[i].name]])),
  );
};
/** The one line of rule 43. `from`: the file, or what the part that keeps this tracker says of it. */
function wordsOf(c: Collection, d: Filled, from: string, isKept: boolean): string {
  const rest = [
    ...(isKept && d.unchanged + d.changed > 0 ? [`${d.written} new, ${d.changed} changed`] : []),
    ...(d.older === 0 ? [] : [`${d.older} older than what stands there`]),
    ...(d.leftOut === 0 ? [] : [`${d.leftOut} left out`]),
    ...(d.emptied === 0 ? [] : [`${some(d.emptied, 'value', 'values')} left empty`]),
    ...(d.asks.length === 0 ? [] : [`${d.asks.length} would change what you decide`]),
  ];
  const what = isKept
    ? from
    : `${some(d.written + d.changed, 'row', 'rows')} into ${nameOf(c.slug)} from ${from}.`;
  return `${what}${rest.length === 0 ? '' : ` ${rest.join(', ')}.`}`;
}
