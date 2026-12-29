import type { JsonObject, Labels } from '@xinu/proto';
import type { Accepted, Proposal, ProposalApplier, Proposals } from '../bots/proposals.ts';
import { readRun } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { FIGURES } from '../voices/claims.ts';
import { keepsDrafts } from './drafts.ts';
import { refuseDocument, takeDocument } from './metric-answer.ts';
import { isOfDocument } from './metric-document.ts';
import { sourceOf } from './query.ts';
import { findCollection, findRow, titleOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import type { Ask, Collection, Evidence } from './types.ts';
import { same, shown } from './values.ts';

/** More than this is taken whole or not at all: nobody ticks a thousand lines. */
const MOST_TICKED = 100;
const MAX_LINE = 300;

interface FieldChange {
  space: string;
  collection: string;
  asks: Ask[];
  metricRev?: number;
}
const changeOf = (p: Pick<Proposal, 'change'>): FieldChange => p.change as unknown as FieldChange;
/** The name of one line, by which the owner leaves it out. */
const tickOf = (a: Pick<Ask, 'recordId' | 'field'>): string => `${a.recordId}:${a.field}`;
const short = (text: string): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length <= MAX_LINE ? line : `${line.slice(0, MAX_LINE)}…`;
};
const whereOf = (all: readonly Evidence[]): string =>
  [
    ...new Set(
      all.map((e) =>
        e.isGuess === true
          ? GUESS
          : e.senderDomain === undefined
            ? KIND[e.kind]
            : `${KIND[e.kind]} from ${e.senderDomain}`,
      ),
    ),
  ].join(', ');
/** Of a day that the bot worked out. */
export const GUESS = 'a guess, as the source gives no such day';
export const KIND: Readonly<Record<Evidence['kind'], string>> = {
  ...{
    mail: 'a mail',
    event: 'the calendar',
    slack: 'Slack',
    text: 'a text',
    web: 'a page',
    send: 'what was sent',
  },
  ...{ owner: 'what you said', errand: 'an errand', file: 'a file', picture: 'a picture' },
  connection: 'a connected account',
};

/** What changes and what the owner reads of it: one line for each field, with the old value, the new one and its place. */
export function askOwner(
  t: Tx,
  proposals: Pick<Proposals, 'queue'>,
  c: Collection,
  asks: readonly Ask[],
  { runId }: { runId?: string },
): string | null {
  const [first] = asks;
  if (first === undefined) return null;
  const title = (a: Ask): string => titleOf(c, findRow(t, a.recordId)?.data ?? {});
  const diff = asks
    .map((a) =>
      [
        `${short(title(a))}: ${a.field}`,
        ...shown(a.before)
          .split('\n')
          .map((l) => `- ${l}`),
        ...shown(a.after)
          .split('\n')
          .map((l) => `+ ${l}`),
        `  From ${whereOf(a.evidence) || 'nowhere that was named'}`,
        ...(c.slug === FIGURES
          ? a.evidence.filter((e) => e.kind === 'mail').map((e) => `  Message: ${short(e.ref)}`)
          : []),
        ...(a.because === undefined ? [] : [`  It says: “${short(a.because)}”`]),
        '',
      ].join('\n'),
    )
    .join('\n');
  const run = runId === undefined ? null : readRun(t, runId);
  const labels: Labels = asks
    .map((a) => a.labels)
    .reduce(unionLabels, { ...NONE, private: true, privateSources: [sourceOf(c)] });
  const metricRev =
    c.slug === FIGURES &&
    asks.every((a) => a.recordId === first.recordId && a.evidence.some((e) => e.kind === 'mail'))
      ? findRow(t, first.recordId)?.rev
      : undefined;
  const change: FieldChange = {
    space: c.space,
    collection: c.slug,
    asks: [...asks],
    ...(metricRev === undefined ? {} : { metricRev }),
  };
  try {
    return proposals.queue(t, {
      ...{ kind: 'tracker_field', target: `${c.space}/${c.slug}`, diff, spaces: [c.space] },
      ...{ origin: first.origin, tainted: labels.untrusted, labels },
      // The rows and the places of the values, so that it goes when one of those is deleted.
      source: {
        ...(run === null ? {} : { threadId: run.threadId, runId: run.id, bot: run.bot }),
        records: [...new Set(asks.map((a) => a.recordId))],
        evidence: [...new Set(asks.flatMap((a) => a.evidence.map((e) => e.ref)))],
      },
      change: change as unknown as JsonObject,
      // Rejected once, the same value from the same place does not come again. From another place it is news.
      same: {
        collection: `${c.space}/${c.slug}`,
        asks: asks.map((a) => ({
          ...{ record: a.recordId, field: a.field, after: a.after },
          from: [...new Set(a.evidence.map((e) => e.ref))].sort(),
        })),
      },
      oneLine:
        asks.length === 1
          ? `${short(title(first))}: ${first.field} becomes ${short(shown(first.after))}`
          : `${asks.length} values of ${c.slug} that you decide`,
      ...(asks.length === 1 || metricRev !== undefined ? { recordId: first.recordId } : {}),
      ...(first.together !== undefined || asks.length < 2 || asks.length > MOST_TICKED
        ? {}
        : {
            items: asks.map((a) => ({
              id: tickOf(a),
              text: `${short(title(a))}, ${a.field}: ${short(shown(a.before))} → ${short(shown(a.after))}`,
            })),
          }),
    });
  } catch (e) {
    if (e instanceof XinuError && e.details?.['reason'] === 'rejected_before') return null;
    throw e;
  }
}

const once = (all: readonly Evidence[]): Evidence[] => [
  ...new Map(all.map((e) => [JSON.stringify(e), e])).values(),
];

/** Puts in force what the owner has taken. From then on it is their word, and it still shows where it came from. */
export const applierOfFields = (
  store: () => RecordStore,
  now: () => number,
  queue: () => Proposals,
): ProposalApplier => ({
  kind: 'tracker_field',
  refused(t, p) {
    if (isOfDocument(p.change)) refuseDocument(t, { queue: queue(), store: store(), now: now() }, p);
  },
  apply(t, p, o: Accepted) {
    if (isOfDocument(p.change)) {
      takeDocument(t, { queue: queue(), store: store(), now: now() }, p, o);
      return {};
    }
    const { space, collection, asks, metricRev } = changeOf(p);
    const c = findCollection(t, space, collection);
    if (c === null)
      throw new XinuError('conflict', 'the tracker is not there any more', { reason: 'removed' });
    const { editedText } = o;
    if (editedText !== undefined && asks.length > 1)
      throw new XinuError('invalid_argument', 'only one value is edited before it is taken', {
        field: 'editedText',
      });
    const changeId = store().newChange();
    const wanted = asks.filter((a) => o.drop?.includes(tickOf(a)) !== true);
    if (asks[0]?.together !== undefined && wanted.length !== asks.length)
      throw new XinuError(
        'invalid_argument',
        metricRev === undefined
          ? 'the step and its day are decided together'
          : 'the figure and its source are decided together',
        { field: 'drop' },
      );
    const holds = wanted.filter((a) => {
      const row = findRow(t, a.recordId);
      return (
        row !== null &&
        row.deletedAt === null &&
        (metricRev === undefined || row.rev === metricRev) &&
        Object.entries(a.together ?? { [a.field]: a.before }).every(([field, before]) =>
          same(row.data[field] ?? null, before),
        )
      );
    });
    // Of many, those go through that still hold. One that does not says so, and the proposal stays.
    if (holds.length === 0 && wanted.length > 0)
      throw new XinuError('conflict', 'the row has changed since this was proposed', {
        reason: 'changed_since',
      });
    // One revision for each row, whatever the number of its fields.
    for (const recordId of new Set(holds.map((a) => a.recordId))) {
      const of = holds.filter((a) => a.recordId === recordId);
      // Older cards had no review snapshot. Taking their fields can only produce a new draft.
      const correction = c.slug === FIGURES && keepsDrafts(c);
      const own: Evidence[] = [{ kind: 'owner', ref: p.id, digest: '', observedAt: now() }];
      store().write(t, {
        ...{ space, collection, key: {}, recordId, origin: 'owner', changeId, deviceId: o.deviceId },
        values: {
          ...Object.fromEntries(of.map((a) => [a.field, editedText ?? a.after])),
          ...(correction ? { status: 'draft', as_of: null } : {}),
        },
        ...(editedText === undefined
          ? {
              labels: of.map((a) => a.labels).reduce(unionLabels, NONE),
              evidence: once(of.flatMap((a) => a.evidence)),
            }
          : { labels: NONE, evidence: own }),
      });
    }
    return {};
  },
});
