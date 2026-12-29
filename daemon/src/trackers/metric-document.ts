import type { JsonObject, Labels } from '@xinu/proto';
import type { Proposals } from '../bots/proposals.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { isObject, unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { isApproved } from './drafts.ts';
import { sourceOf } from './query.ts';
import { deciders, findCollection, findRow, revisionsOf } from './rows.ts';
import type { Ask, Collection, Evidence, RowOf, Values } from './types.ts';
import { sameKey, shown } from './values.ts';

/** More than these stand on no card: nobody ticks a thousand lines. */
const MOST_FIGURES = 100;
const MAX_LINE = 300;

/** The file in which a figure was found. `key` names it the next time that it is read, too. */
export type FigureDocument = NonNullable<Evidence['document']>;
/** One line of the card of a document: the figure as it is when the owner takes it. */
export interface DocumentFigure {
  recordId: string;
  rev: number;
  values: Values;
  /** It takes the place of one that is approved. */
  correction: boolean;
  page?: number;
}
export interface DocumentChange {
  space: string;
  collection: string;
  document: { key: string; name: string };
  figures: DocumentFigure[];
  /** The fields that stand on the card alone, of every figure. */
  asks: Ask[];
  /** What the owner has left out when they took the others. */
  out?: DocumentFigure[];
}
interface Open {
  id: string;
  document: { key: string; name: string };
  figures: DocumentFigure[];
  asks: Ask[];
  from: { threadId?: string; runId?: string; bot?: string };
}

export const isOfDocument = (change: unknown): change is DocumentChange =>
  isObject(change) && isObject(change['document']) && Array.isArray(change['figures']);

/** Without one of these a figure is decided on a card of its own, where the owner can fill it in. */
const isWhole = (v: Values): boolean =>
  typeof v['value'] === 'number' &&
  ['metric', 'period', 'unit'].every((f) => typeof v[f] === 'string' && v[f].trim() !== '');

const textIn = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
/** What waits as one document: the card of several figures, or the one of its first. */
function openOf(id: string, source: unknown, change: unknown): Open | null {
  if (!isObject(source) || !isObject(change) || !isObject(source['document'])) return null;
  const { key, name, page } = source['document'];
  if (typeof key !== 'string' || typeof name !== 'string') return null;
  const [threadId, runId, bot] = ['threadId', 'runId', 'bot'].map((f) => textIn(source[f]));
  const about = {
    ...{ id, document: { key, name }, asks: (change['asks'] ?? []) as unknown as Ask[] },
    from: {
      ...(threadId === undefined ? {} : { threadId }),
      ...(runId === undefined ? {} : { runId }),
      ...(bot === undefined ? {} : { bot }),
    },
  };
  if (isOfDocument(change)) return { ...about, figures: change.figures };
  const { metric } = source;
  if (!isObject(metric)) return null;
  const { recordId, rev, values } = metric as unknown as DocumentFigure;
  const figure = { recordId, rev, values, correction: change['correction'] === true };
  return { ...about, figures: [{ ...figure, ...(typeof page === 'number' ? { page } : {}) }] };
}

/** A chat may hear of what was asked in another one of its space, unless that one is private to a device. */
const SEEN = `(?2 IS NULL OR p.source ->> '$.threadId' IS NULL OR EXISTS (
  SELECT 1 FROM threads a JOIN threads b ON b.id = ?2
  WHERE a.id = p.source ->> '$.threadId' AND a.space = b.space
    AND (a.private_to IS NULL OR a.private_to = b.private_to)))`;
const parsed = (v: unknown): unknown => (typeof v === 'string' ? JSON.parse(v) : null);

function openFor(t: Reader, c: Collection, key: string, threadId: string | undefined): Open[] {
  return t
    .prepare(
      `SELECT p.id, p.source, p.change FROM proposals p
       WHERE p.kind = 'tracker_field' AND p.state = 'open' AND p.target = ?1 AND ${SEEN}
         AND p.source ->> '$.document.key' = ?3 ORDER BY p.id`,
    )
    .all([`${c.space}/${c.slug}`, threadId ?? null, key])
    .flatMap((x) => openOf(String(x['id']), parsed(x['source']), parsed(x['change'])) ?? []);
}
/** The cards of several figures on which this row stands. */
export function documentsWith(t: Reader, recordId: string): Open[] {
  return t
    .prepare(
      `SELECT p.id, p.source, p.change FROM proposals p
       WHERE p.kind = 'tracker_field' AND p.state = 'open'
         AND EXISTS (SELECT 1 FROM json_each(p.change, '$.figures') f WHERE f.value ->> 'recordId' = ?)
       ORDER BY p.id`,
    )
    .all([recordId])
    .flatMap((x) => openOf(String(x['id']), parsed(x['source']), parsed(x['change'])) ?? []);
}
/** What stands of this row only on the card of its document. Null: it is on none. */
export function heldOf(t: Reader, recordId: string): { asks: Ask[]; threadId?: string } | null {
  const [one] = documentsWith(t, recordId);
  if (one === undefined) return null;
  const { threadId } = one.from;
  return {
    asks: one.asks.filter((a) => a.recordId === recordId),
    ...(threadId === undefined ? {} : { threadId }),
  };
}
/** Whether such a card holds another value for a figure that is approved. */
export const correctsInDocument = (t: Reader, recordId: string): boolean =>
  documentsWith(t, recordId).some((x) => x.figures.some((f) => f.recordId === recordId && f.correction));

/** The file that a figure was read in. What comes now says it, else the values that stand there. */
export function documentOf(t: Reader, row: RowOf, asks: readonly Ask[]): FigureDocument | null {
  const own = asks.flatMap((a) => a.evidence);
  const by = deciders(revisionsOf(t, row.id));
  const there = [by.get('value'), ...by.values()].flatMap((x) => x?.evidence ?? []);
  return (asks.length > 0 ? own : there).find((e) => e.document !== undefined)?.document ?? null;
}

const short = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= MAX_LINE ? line : `${line.slice(0, MAX_LINE)}…`;
};
function lineOf(t: Reader, { recordId, values, correction, page }: DocumentFigure): string {
  const now = correction ? (findRow(t, recordId)?.data ?? {}) : null;
  const day = values['as_of'];
  return [
    `${short(`${shown(values['metric'])}, ${shown(values['period'])}`)}: ${shown(values['value'])} ${short(shown(values['unit']))}`,
    ...(page === undefined ? [] : [`page ${page}`]),
    ...(typeof day === 'string' && day !== '' ? [`as of ${day}`] : []),
    ...(now === null ? [] : [`now approved: ${shown(now['value'])} ${short(shown(now['unit']))}`]),
  ].join(', ');
}

/** One card with every figure of a document, in the place of those that are given. Null: the owner did not want just this. */
function queueDocument(
  t: Tx,
  queue: Proposals,
  c: Collection,
  w: Pick<Open, 'document' | 'figures' | 'asks' | 'from'> & { instead: readonly string[] },
): string | null {
  const { document, asks, from } = w;
  const figures = w.figures.toSorted((a, b) => (a.recordId < b.recordId ? -1 : 1));
  const rows = figures.flatMap((f) => findRow(t, f.recordId) ?? []);
  const labels: Labels = [...rows, ...asks]
    .map((x) => x.labels)
    .reduce(unionLabels, {
      ...{ ...NONE, private: true, privateSources: [sourceOf(c)] },
    });
  const by = rows.flatMap((r) => [...new Set(deciders(revisionsOf(t, r.id)).values())]);
  const lines = figures.map((f) => ({ id: f.recordId, text: lineOf(t, f) }));
  const title = `${figures.length} ${figures.length === 1 ? 'figure' : 'figures'} from ${short(document.name)}`;
  const [instead, ...more] = w.instead;
  try {
    const id = queue.queue(t, {
      ...{ kind: 'tracker_field', target: `${c.space}/${c.slug}`, spaces: [c.space] },
      ...{ origin: asks[0]?.origin ?? rows[0]?.origin ?? 'agent', labels, tainted: labels.untrusted },
      source: {
        ...from,
        records: figures.map((f) => f.recordId),
        evidence: [...new Set([...by, ...asks].flatMap((x) => x.evidence.map((e) => e.ref)))],
        document,
        figures: figures as unknown as JsonObject[],
      },
      oneLine: title,
      diff: [`${title}. What you take is approved.`, ...lines.map((x) => x.text)].join('\n'),
      items: lines,
      change: {
        ...{ space: c.space, collection: c.slug, document, figures, asks },
      } as unknown as JsonObject,
      // As for one figure, the snapshot in text keeps every decimal.
      same: {
        document: document.key,
        figures: figures.map((f) => ({ recordId: f.recordId, rev: f.rev, values: JSON.stringify(f.values) })),
      },
      ...(instead === undefined ? {} : { instead }),
    });
    for (const old of more) if (old !== id) queue.lapse(t, old);
    return id;
  } catch (e) {
    if (e instanceof XinuError && e.details?.['reason'] === 'rejected_before') return null;
    throw e;
  }
}

/**
 * The card of the document in which a figure was found, with this one on it. Null: it is the only one of that document that
 * waits, or cannot stand on a line, and gets a card of its own. `before`: the card that this one then takes the place of.
 */
export function joinDocument(
  t: Tx,
  queue: Proposals,
  c: Collection,
  w: { document: FigureDocument; figure: DocumentFigure; asks: readonly Ask[]; from: Open['from'] },
): { id: string | null; before?: string } {
  const { figure, from } = w;
  const { key, name } = w.document;
  const open = openFor(t, c, key, from.threadId);
  const own = open.find((x) => x.figures.length === 1 && x.figures[0]?.recordId === figure.recordId);
  const alone = own === undefined ? { id: null } : { id: null, before: own.id };
  if (!isWhole(figure.values)) return alone;
  const cards = open.filter((x) => x.figures.every((f) => isWhole(f.values)));
  const others = cards.flatMap((x) => x.figures).filter((f) => f.recordId !== figure.recordId);
  if (others.length === 0 || others.length >= MOST_FIGURES) return alone;
  const id = queueDocument(t, queue, c, {
    document: { key, name },
    figures: [...others, figure],
    asks: [...cards.flatMap((x) => x.asks).filter((a) => a.recordId !== figure.recordId), ...w.asks],
    // The card stays in the talk in which it stands.
    from: { ...from, ...cards[0]?.from },
    instead: cards.map((x) => x.id),
  });
  return id === null ? alone : { id };
}

/** The other figures of a card go on without this row, which has changed or is gone. */
export function leaveDocuments(t: Tx, queue: Proposals, recordId: string): void {
  for (const x of documentsWith(t, recordId))
    if (goOn(t, queue, x, (f) => f.recordId !== recordId, [x.id]) === null) queue.lapse(t, x.id);
}
function goOn(
  t: Tx,
  queue: Proposals,
  x: Open,
  stays: (f: DocumentFigure) => boolean,
  instead: readonly string[],
): string | null {
  const figures = x.figures.filter(stays);
  const row = figures[0] === undefined ? null : findRow(t, figures[0].recordId);
  const c = row === null ? null : findCollection(t, row.space, row.collection);
  if (c === null) return null;
  const ids = new Set(figures.map((f) => f.recordId));
  return queueDocument(t, queue, c, {
    ...x,
    figures,
    asks: x.asks.filter((a) => ids.has(a.recordId)),
    instead,
  });
}

/**
 * Something goes for good. Its line goes with it, and the values of the others, which may stand on the card alone, go on on
 * a new one before the old one is emptied.
 */
export function purgeFigures(t: Tx, queue: Proposals, refs: readonly string[]): void {
  const gone = new Set(refs);
  const open = t
    .prepare(
      `SELECT p.id, p.source, p.change FROM proposals p
       WHERE p.kind = 'tracker_field' AND p.state = 'open' AND json_type(p.change, '$.figures') = 'array'
         AND EXISTS (SELECT 1 FROM json_tree(p.source) j WHERE j.atom IN (SELECT value FROM json_each(?)))`,
    )
    .all([JSON.stringify(refs)])
    .flatMap((x) => openOf(String(x['id']), parsed(x['source']), parsed(x['change'])) ?? []);
  for (const x of open) {
    const isFrom = (all: readonly { evidence: Evidence[] }[]): boolean =>
      all.some((y) => y.evidence.some((e) => gone.has(e.ref)));
    const stays = (f: DocumentFigure): boolean =>
      !gone.has(f.recordId) &&
      !isFrom(x.asks.filter((a) => a.recordId === f.recordId)) &&
      !isFrom([...deciders(revisionsOf(t, f.recordId)).values()]);
    queue.lapse(t, x.id);
    goOn(t, queue, x, stays, []);
  }
}

/** Whether the owner has left this figure of this document out before. It is not asked again. */
export function leftOutOf(
  t: Reader,
  c: Collection,
  w: { key: string; threadId: string; values: Values },
): boolean {
  return t
    .prepare(
      `SELECT p.state, p.source, p.change FROM proposals p
       WHERE p.kind = 'tracker_field' AND p.state IN ('accepted', 'rejected') AND p.target = ?1 AND ${SEEN}
         AND p.source ->> '$.document.key' = ?3`,
    )
    .all([`${c.space}/${c.slug}`, w.threadId, w.key])
    .flatMap((x) => {
      const change = parsed(x['change']);
      if (x['state'] === 'accepted') return isOfDocument(change) ? (change.out ?? []) : [];
      return openOf('', parsed(x['source']), change)?.figures ?? [];
    })
    .some((f) => ['metric', 'period', 'unit', 'value'].every((k) => sameKey(f.values[k], w.values[k])));
}

/** Whether a row is a draft of nobody but the document, so that it goes when its line is left out. */
export const isDraftOf = (row: RowOf | null, f: DocumentFigure): row is RowOf =>
  row !== null && row.deletedAt === null && row.rev === f.rev && !f.correction && !isApproved(row.data);
