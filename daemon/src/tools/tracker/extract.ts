import { randomUUID } from 'node:crypto';
import type { DigestCard, DigestItem, JsonObject } from '@xinu/proto';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { WriterParts } from '../../tasks/teach/writer.ts';
import { BOOKING } from '../../trackers/booking-gate.ts';
import { PIPELINE } from '../../trackers/contact.ts';
import { offerDeskDrafts, waitingDesks } from '../../trackers/desk-drafts.ts';
import { deskRefs, desksToTell } from '../../trackers/desks.ts';
import { TRIPS } from '../../trackers/domains.ts';
import { type Extractor, extracted } from '../../trackers/extract.ts';
import { type Booked, bookingExtractor } from '../../trackers/extractors/booking.ts';
import { type Known, type Said, pipelineExtractor } from '../../trackers/extractors/pipeline.ts';
import { type ItemParts, type SourceItem, itemAt } from '../../trackers/items.ts';
import { listedFor } from '../../trackers/listed.ts';
import { investorsOf } from '../../trackers/participant.ts';
import { writeSaid } from '../../trackers/pipeline-rows.ts';
import { noteRead, stillWaiting, wasRead } from '../../trackers/reading.ts';
import { findCollection } from '../../trackers/rows.ts';
import { refuse } from '../../trackers/schema.ts';
import { type RecordStore, requireRight, requireSight } from '../../trackers/store.ts';
import { putTrip, tripOf } from '../../trackers/trip-card.ts';
import { writeBooked } from '../../trackers/trip-rows.ts';
import { threadBehind } from '../cards/digest.ts';
import type { ToolContext, ToolResult } from '../types.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

export interface ExtractParts extends ItemParts {
  store: () => Store;
  records: () => RecordStore;
  call: WriterParts;
  /** The stages of a pipeline that is not there yet, from its template. */
  stagesOf: (r: Reader, space: string) => readonly string[];
}
type Answer = (value: JsonObject) => ToolResult;
interface At {
  ctx: ToolContext;
  item: SourceItem;
  now: number;
}

/** One tracker that fills itself: who is asked what, and what is done with the answer. */
interface Filling<T, With> {
  collection: string;
  extractor: Extractor<T, With>;
  /** What code knows before the question, or why there is none. */
  before(r: Reader, item: SourceItem): { more: With } | { nothing: string };
  /** Get supporting mail outside the transaction. Check the rows again in the commit of the result. */
  prepare?(said: T, item: SourceItem, ctx: ToolContext): Promise<Finish>;
  /** In the transaction of the call. `null`: the item says nothing for this tracker. */
  write(t: Tx, said: T, at: At): Filled | null;
  /** Over the card with an item that could not be read. */
  unread: string;
}
type Filled = JsonObject & { records: { id: string; change: string }[] };
type Finish = (t: Tx, written: Filled) => JsonObject[];
const isNothing = (f: Filled | null): boolean => f === null || f['unchanged'] === true;
const UNCHANGED: JsonObject = { records: [], proposals: [], unchanged: true };

const pipeline = (p: ExtractParts, space: string): Filling<Said | 'nobody', Known> => ({
  ...{ collection: PIPELINE, extractor: pipelineExtractor, unread: 'Not read for the pipeline' },
  before(r, item) {
    const who = item.people.filter(({ address }) => investorsOf(r, space)(address));
    if (who.length === 0) return { nothing: 'Nobody in it is an investor.' };
    return { more: { who, day: dayOf(item.at, ownerZone(r)).name, stages: p.stagesOf(r, space) } };
  },
  write(t, said, { ctx, item, now }) {
    if (said === 'nobody') return null;
    const written = writeSaid(t, p.records(), { space, runId: ctx.runId, item, said, now });
    const asks = said.asks !== null && !item.isAnswered && !item.isAutomatic ? said.asks : null;
    if (asks !== null) putCard(t, ctx, item, asked(item, written.name, asks));
    const { record, proposals, empty } = written;
    return {
      ...{ records: record === null ? [] : [{ ...record }], proposals, empty },
      ...(asks === null
        ? {}
        : { shown: 'The owner has a card with what is asked of them. Do not repeat it.' }),
    };
  },
});

const NOT_IN_TRIPS = 'Not in your trips';
const NOT_ALL_READ = 'Not all of a booking was read';
/** Their names are a stranger's, so no link stands in them. */
const listed = (names: readonly string[]): string =>
  `${names.length === 1 ? 'its file' : 'its files'} ${names.map((n) => `“${plainName(n)}”`).join(', ')}`;
/** What of the files nobody has read. A mail that names a flight itself can have the next one in a file. */
const notReadOf = ({ unread = [], cut = [] }: SourceItem): string[] => [
  ...(unread.length === 0 ? [] : [`${listed(unread)} could not be read`]),
  ...(cut.length === 0 ? [] : [`only the beginning of ${listed(cut)} was read`]),
];
const plainName = (s: string): string => insideQuotes(s.replaceAll(LINK, '').trim().slice(0, 80));

/** Their number and not their names: a stranger chose those, and the run that has the tools hears no word of a file. */
const unreadOf = ({ unread = [], cut = [] }: SourceItem): JsonObject =>
  unread.length + cut.length === 0
    ? {}
    : { filesNotRead: unread.length + cut.length, told: 'The owner has a card that names these files.' };

const booking = (p: ExtractParts, space: string): Filling<Booked[], { day: string }> => ({
  ...{ collection: TRIPS, extractor: bookingExtractor, unread: 'Not read for your trips' },
  before: (r, item) => ({ more: { day: dayOf(item.at, ownerZone(r)).name } }),
  prepare: (said, item, ctx) => withDesk(p, ctx, said, item),
  write(t, said, { ctx, item, now }) {
    const whys = notReadOf(item);
    const tell = (title: string): void => {
      if (whys.length > 0) putCard(t, ctx, item, { ...leftOver(item, whys.join(', and ')), title });
    };
    // A file that can be the ticket: the owner looks, and no model guesses.
    if (said.length === 0) {
      tell(NOT_IN_TRIPS);
      return whys.length === 0
        ? null
        : { ...{ records: [], proposals: [], unchanged: true }, ...unreadOf(item) };
    }
    const { runId, threadId } = ctx;
    const { trips, leftOut, ...written } = writeBooked(t, p.records(), said, {
      ...{ space, threadId, runId, item, now },
    });
    for (const name of trips) {
      const trip = tripOf(t, space, name);
      if (trip !== null) putTrip(t, { threadId, runId }, trip);
    }
    if (leftOut.length > 0)
      whys.unshift('it speaks of a booking without a code that tells which one is meant');
    tell(leftOut.length > 0 ? NOT_IN_TRIPS : NOT_ALL_READ);
    return {
      ...{
        records: written.records.map((x) => ({ ...x })),
        proposals: written.proposals,
        empty: written.empty,
        ...unreadOf(item),
      },
      ...(trips.length === 0 ? {} : { shown: 'The owner has a card of the whole trip. Do not repeat it.' }),
    };
  },
});

/** One mail or meeting that the check of this run has found becomes rows (rules 13 to 15, 19 and 23). */
export async function extractOne(
  p: ExtractParts,
  a: { collection: string; extractor: string; source: string },
  ctx: ToolContext,
  answer: Answer,
): Promise<ToolResult> {
  const { space } = ctx;
  if (a.extractor !== BOOKING) {
    // What an investor has sent along is read by nobody without a word of the owner.
    const { enclosed: _, ...bare } = p;
    void _;
    return readOne(bare, pipeline(p, space), a, ctx, answer);
  }
  return readOne(p, booking(p, space), a, ctx, answer);
}

async function readOne<T, With>(
  p: ExtractParts,
  f: Filling<T, With>,
  a: { collection: string; source: string },
  ctx: ToolContext,
  answer: Answer,
): Promise<ToolResult> {
  const { collection, extractor } = f;
  if (a.collection !== collection) refuse('collection', `is "${collection}" for this extractor`);
  const { space, bot, runId } = ctx;
  const read = <X>(fn: (r: Reader) => X): X => p.store().readTx(fn);
  const listed = read((r) => listedFor(r, runId, extractor.name, a.source));
  if (listed === null) return refuse('source', 'is an item that this run was given, such as "item-1"');
  const is = { space, extractor: extractor.name };
  const checkRights = (r: Reader): void => {
    const c = findCollection(r, space, collection);
    if (c !== null) requireRight(r, requireSight(r, c, collection, bot), bot);
  };
  read(checkRights);
  if (extractor.name === BOOKING) {
    const due = (r: Reader) => waitingDesks(r, space, listed.ref, ctx.clock.now());
    const pending = read(due);
    if (pending !== null) {
      const refs = new Set(pending.map((d) => d.mail.ref));
      // A flight can have prompted the draft. Even a later intake reclaiming an expired lease
      // needs that message as well as the rental mail.
      if (pending.length > 0) refs.add(listed.ref);
      const mails = await deskMails(p, ctx, refs);
      return ctx.commit((t) => {
        checkRights(t);
        const current = due(t);
        if (current === null) return answer(UNCHANGED);
        const live = mails.has(listed.ref) ? current : [];
        const drafts = offerDeskDrafts(t, ctx, listed, ctx.clock.now(), live, mails);
        return withDrafts(answer(UNCHANGED), drafts);
      });
    }
  }
  const waiting = (r: Reader): boolean => stillWaiting(r, is, listed.ref);
  /** Record the ref alone for a duplicate. Only a reading starts a two-day window. */
  const skip = (t: Tx): void => {
    if (waiting(t)) noteRead(t, is, listed, { state: 'nothing', now: ctx.clock.now() });
  };
  const nothing = (note?: string): ToolResult =>
    ctx.commit((t) => {
      skip(t);
      return answer(note === undefined ? UNCHANGED : { ...UNCHANGED, note });
    });
  if (!read(waiting)) return answer(UNCHANGED);
  const item = await itemAt(p, space, listed, ctx.signal);
  if (item === null) return nothing('It is not there any more, so nothing was written.');
  const duplicate = (r: Reader): boolean => !waiting(r) || wasRead(r, is, item);
  if (read(duplicate)) return nothing();
  const known = read((r) => f.before(r, item));
  if ('nothing' in known) return nothing(known.nothing);

  let said: T | null;
  try {
    const of = { runId, bot, space, threadId: ctx.threadId };
    said = await extracted(p.call, extractor, { of, stepId: ctx.stepId, item, more: known.more }, ctx.signal);
  } catch (e) {
    // Tell the owner, but leave a booking unread for the scheduler's follow-up.
    if (e instanceof XinuError && e.code === 'out_of_budget')
      p.store().tx((t) => {
        if (duplicate(t)) return skip(t);
        if (extractor.name !== BOOKING) noteRead(t, is, item, { state: 'failed', now: ctx.clock.now() });
        const why = 'the limit on what it may cost was reached';
        putCard(t, ctx, item, { ...leftOver(item, why), title: f.unread });
      });
    throw e;
  }
  let finish: Finish | undefined;
  if (said !== null && f.prepare !== undefined) {
    if (read(duplicate)) return nothing();
    read(checkRights);
    finish = await f.prepare(said, item, ctx);
  }
  return ctx.commit((t) =>
    t.savepoint(() => {
      const now = ctx.clock.now();
      // Another run may have read it meanwhile.
      if (duplicate(t)) {
        skip(t);
        return answer(UNCHANGED);
      }
      if (said === null) {
        noteRead(t, is, item, { state: 'failed', now });
        const why = 'no model gave an answer that could be used';
        putCard(t, ctx, item, { ...leftOver(item, why), title: f.unread });
        const text =
          'tool_failed: this item could not be read. The owner was told, so go on with the next one.';
        return { ...answer({}), isError: true, content: [{ type: 'text', text }] };
      }
      checkRights(t);
      const written = f.write(t, said, { ctx, item, now });
      const drafts = written === null ? [] : (finish?.(t, written) ?? []);
      if (drafts.length === 0) noteRead(t, is, item, { state: isNothing(written) ? 'nothing' : 'done', now });
      return withDrafts(answer(written ?? UNCHANGED), drafts);
    }),
  );
}

/** Adds the one message to a rental company that a landing has made necessary. The run hands it to the tool for drafts. */
async function withDesk(
  p: ExtractParts,
  ctx: ToolContext,
  said: Booked[],
  item: SourceItem,
): Promise<Finish> {
  const { space } = ctx;
  const refs = p.read((r) => deskRefs(r, space, said, item));
  const mails = await deskMails(p, ctx, refs);
  mails.set(item.ref, item);
  return (t, written) => {
    const changed = new Set(written.records.filter((x) => x.change !== 'unchanged').map((x) => x.id));
    if (changed.size === 0) return [];
    const now = ctx.clock.now();
    return offerDeskDrafts(t, ctx, item, now, desksToTell(t, space, now, changed), mails);
  };
}

async function deskMails(
  p: ExtractParts,
  ctx: ToolContext,
  refs: ReadonlySet<string>,
): Promise<Map<string, SourceItem>> {
  const mails = new Map<string, SourceItem>();
  for (const ref of refs) {
    const found = await itemAt(p, ctx.space, { kind: 'mail', ref }, ctx.signal);
    if (found !== null) mails.set(ref, found);
  }
  return mails;
}

function withDrafts(done: ToolResult, drafts: JsonObject[]): ToolResult {
  if (drafts.length === 0) return done;
  const text = `A rental desk is closed at the landing. Call \`draft_message\` once for each of these, just so: ${JSON.stringify(drafts)}`;
  return { ...done, content: [...done.content, { type: 'text', text }] };
}

type Card = Pick<DigestCard, 'title' | 'items'>;
const LINK = /\bhttps?:\/\/\S+/giu;
const from = ({ subject, kind }: SourceItem): string =>
  `${kind === 'mail' ? 'The mail' : 'The meeting'} “${insideQuotes(subject.replaceAll(LINK, '').replaceAll(/\s+/g, ' ').trim().slice(0, 120))}”`;
const sourceOf = ({ kind, ref, sender, link }: SourceItem) => ({
  source: { kind, ref },
  ...(sender === '' ? {} : { sender }),
  ...(link === '' ? {} : { link }),
});

const actionsOf = ({ link }: SourceItem): DigestItem['actions'] =>
  link === '' ? ['dismiss'] : ['open', 'dismiss'];
/** A mail that asks something can be answered from its card. A meeting has nobody to write to. */
const answersOf = (item: SourceItem): DigestItem['actions'] => {
  const isAnswerable = threadBehind({ kind: item.kind, ref: item.ref }) !== null;
  return [...(isAnswerable ? (['draft_reply'] as const) : []), ...actionsOf(item)];
};

/** What an investor asks for, in their words, without a link that a stranger chose. */
const asked = (item: SourceItem, name: string, line: string): Card => ({
  title: 'An investor asks you for something',
  items: [
    {
      ...{ id: randomUUID(), title: `${name} asks: “${insideQuotes(line.replaceAll(LINK, '').trim())}”` },
      ...{ summary: from(item), ...sourceOf(item), asksOwner: true },
      actions: answersOf(item),
    },
  ],
});
const leftOver = (item: SourceItem, why: string): Pick<Card, 'items'> => ({
  items: [
    {
      ...{ id: randomUUID(), title: from(item), summary: `Look at it yourself: ${why}.` },
      ...{ ...sourceOf(item), asksOwner: false, actions: actionsOf(item) },
    },
  ],
});
function putCard(t: Tx, ctx: ToolContext, item: SourceItem, card: Card): void {
  const now = ctx.clock.now();
  t.putCard({
    ...{ kind: 'digest', threadId: ctx.threadId, runId: ctx.runId, createdBy: 'engine', labels: item.labels },
    body: { ...card, range: { from: Math.min(item.at, now - 1), to: now, gaps: [] }, leftOut: 0 },
  });
}
