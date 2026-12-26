import { randomUUID } from 'node:crypto';
import type { DigestCard, DigestItem, JsonObject } from '@xinu/proto';
import { dayOf, ownerZone } from '../../engine/zone.ts';
import type { Reader } from '../../engine/rows.ts';
import { XinuError } from '../../errors.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { WriterParts } from '../../tasks/teach/writer.ts';
import { PIPELINE } from '../../trackers/contact.ts';
import { extracted } from '../../trackers/extract.ts';
import { type Said, pipelineExtractor } from '../../trackers/extractors/pipeline.ts';
import { type ItemParts, type SourceItem, itemAt } from '../../trackers/items.ts';
import { investorsOf, listedFor } from '../../trackers/participant.ts';
import { writeSaid } from '../../trackers/pipeline-rows.ts';
import { noteRead, wasRead } from '../../trackers/reading.ts';
import { findCollection } from '../../trackers/rows.ts';
import { refuse } from '../../trackers/schema.ts';
import { type RecordStore, requireRight, requireSight } from '../../trackers/store.ts';
import type { ToolContext, ToolResult } from '../types.ts';

export interface ExtractParts extends ItemParts {
  store: () => Store;
  records: () => RecordStore;
  call: WriterParts;
  /** The stages of a pipeline that is not there yet, from its template. */
  stagesOf: (r: Reader, space: string) => readonly string[];
}
type Answer = (value: JsonObject) => ToolResult;

/** One mail or meeting that the check of this run has found becomes a row (rules 13 to 15 and 19). */
export async function extractOne(
  p: ExtractParts,
  a: { collection: string; extractor: string; source: string },
  ctx: ToolContext,
  answer: Answer,
): Promise<ToolResult> {
  if (a.collection !== PIPELINE) refuse('collection', `is "${PIPELINE}" for this extractor`);
  const { space, bot, runId } = ctx;
  const read = <T>(fn: (r: Reader) => T): T => p.store().readTx(fn);
  const listed = read((r) => listedFor(r, runId, a.source));
  if (listed === null) return refuse('source', 'is an item that this run was given, such as "item-1"');
  const is = { space, extractor: PIPELINE };
  read((r) => {
    const c = findCollection(r, space, PIPELINE);
    if (c !== null) requireRight(r, requireSight(r, c, PIPELINE, bot), bot);
  });
  const known = { records: [], proposals: [], unchanged: true };
  const isRead = (r: Reader, content?: string): boolean =>
    wasRead(r, is, {
      ...{ ref: listed.ref, now: ctx.clock.now() },
      ...(content === undefined ? {} : { content }),
    });
  /** Nothing is written, and no run looks at it again. */
  const nothing = (note?: string, content?: string): ToolResult =>
    ctx.commit((t) => {
      const x = content === undefined ? listed : { ...listed, content };
      if (!isRead(t)) noteRead(t, is, x, { state: 'nothing', now: ctx.clock.now() });
      return answer(note === undefined ? known : { ...known, note });
    });
  if (read((r) => isRead(r))) return answer(known);
  const item = await itemAt(p, space, listed, ctx.signal);
  if (item === null) return nothing('It is not there any more, so nothing was written.');
  // The same words under another id.
  if (read((r) => isRead(r, item.content))) return nothing(undefined, item.content);
  const { who, day, stages } = read((r) => ({
    who: item.people.filter(({ address }) => investorsOf(r, space)(address)),
    day: dayOf(item.at, ownerZone(r)).name,
    stages: p.stagesOf(r, space),
  }));
  if (who.length === 0) return nothing('Nobody in it is an investor.', item.content);

  let said: Said | 'nobody' | null;
  try {
    const of = { runId, bot, space, threadId: ctx.threadId };
    const o = { of, stepId: ctx.stepId, item, more: { who, day, stages } };
    said = await extracted(p.call, pipelineExtractor, o, ctx.signal);
  } catch (e) {
    // The owner looks at this one themself. The run ends by the same limit, and the rest of its list waits for the next.
    if (e instanceof XinuError && e.code === 'out_of_budget')
      p.store().tx((t) => {
        noteRead(t, is, item, { state: 'failed', now: ctx.clock.now() });
        putCard(t, ctx, item, leftOver(item, 'the limit on what it may cost was reached'));
      });
    throw e;
  }
  return ctx.commit((t) =>
    t.savepoint(() => {
      const now = ctx.clock.now();
      // Another run may have read it meanwhile.
      if (isRead(t, item.content)) return answer(known);
      if (said === null) {
        noteRead(t, is, item, { state: 'failed', now });
        putCard(t, ctx, item, leftOver(item, 'no model gave an answer that could be used'));
        const text =
          'tool_failed: this item could not be read. The owner was told, so go on with the next one.';
        return { ...answer({}), isError: true, content: [{ type: 'text', text }] };
      }
      const written = said === 'nobody' ? null : writeSaid(t, p.records(), { space, runId, item, said, now });
      noteRead(t, is, item, { state: written === null ? 'nothing' : 'done', now });
      if (said === 'nobody' || written === null) return answer(known);
      const asks = said.asks !== null && !item.isAnswered && !item.isAutomatic ? said.asks : null;
      if (asks !== null) putCard(t, ctx, item, asked(item, written.name, asks));
      const { record, proposals, empty } = written;
      return answer({
        ...{ records: record === null ? [] : [{ ...record }], proposals, empty },
        ...(asks === null
          ? {}
          : { shown: 'The owner has a card with what is asked of them. Do not repeat it.' }),
      });
    }),
  );
}

type Card = Pick<DigestCard, 'title' | 'items'>;
const LINK = /\bhttps?:\/\/\S+/giu;
const from = ({ subject, kind }: SourceItem): string =>
  `${kind === 'mail' ? 'The mail' : 'The meeting'} “${subject.replaceAll(LINK, '').replaceAll(/\s+/g, ' ').trim().slice(0, 120)}”`;
const sourceOf = ({ kind, ref, sender, link }: SourceItem) => ({
  source: { kind, ref },
  ...(sender === '' ? {} : { sender }),
  ...(link === '' ? {} : { link }),
});

const actionsOf = ({ link }: SourceItem): DigestItem['actions'] =>
  link === '' ? ['dismiss'] : ['open', 'dismiss'];

/** What an investor asks for, in their words, without a link that a stranger chose. */
const asked = (item: SourceItem, name: string, line: string): Card => ({
  title: 'An investor asks you for something',
  items: [
    {
      ...{ id: randomUUID(), title: `${name} asks: “${line.replaceAll(LINK, '').trim()}”` },
      ...{ summary: from(item), ...sourceOf(item), asksOwner: true },
      actions: actionsOf(item),
    },
  ],
});
const leftOver = (item: SourceItem, why: string): Card => ({
  title: 'Not read for the pipeline',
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
