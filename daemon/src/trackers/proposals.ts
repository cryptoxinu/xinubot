import type { Json, JsonObject, Labels } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { isLong } from '../bots/long-diff.ts';
import type { Accepted, Proposal, ProposalApplier, ProposalDraft, Proposals } from '../bots/proposals.ts';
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

/** What of a run goes with a proposal. */
type Asked = { threadId?: string; runId?: string; bot?: string };

/** One field as the owner reads it: the old value, the new one and its place. */
const linesOf = (c: Collection, a: Ask, title: string): string[] => [
  `${short(title)}: ${a.field}`,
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
];

/** Each row of these can be answered by itself. A figure has a card of its own, and two fields can be one decision. */
const isByRow = (c: Collection, asks: readonly Ask[]): boolean =>
  c.slug !== FIGURES &&
  asks.length <= MOST_TICKED &&
  asks.every((a) => a.together === undefined) &&
  new Set(asks.map((a) => a.recordId)).size > 1;

/** What makes an ask the same as another one: the value and the places that it is from. */
const askKey = (a: Ask) => ({
  ...{ record: a.recordId, field: a.field, after: a.after },
  from: [...new Set(a.evidence.map((e) => e.ref))].sort(),
});

/** Where the lines about each ask stand in the diff. A blank line stands between two of them. */
function placesOf(asks: readonly Ask[], blocks: readonly string[][]): JsonObject[] {
  let from = 0;
  return asks.map(({ recordId }, i) => {
    const lines = blocks[i]?.length ?? 0;
    const place = { record: recordId, from, lines };
    from += lines + 1;
    return place;
  });
}

function draftOf(
  t: Tx,
  c: Collection,
  asks: readonly [Ask, ...Ask[]],
  o: { asked: Asked; isPart?: true },
): ProposalDraft {
  const [first] = asks;
  const title = (a: Ask): string => titleOf(c, findRow(t, a.recordId)?.data ?? {});
  const blocks = asks.map((a) => linesOf(c, a, title(a)));
  const diff = blocks.map((lines) => [...lines, ''].join('\n')).join('\n');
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
  return {
    ...{ kind: 'tracker_field', target: `${c.space}/${c.slug}`, diff, spaces: [c.space] },
    ...{ origin: first.origin, tainted: labels.untrusted, labels },
    // The rows and the places of the values, so that it goes when one of those is deleted.
    source: {
      ...o.asked,
      records: [...new Set(asks.map((a) => a.recordId))],
      evidence: [...new Set(asks.flatMap((a) => a.evidence.map((e) => e.ref)))],
      // Which lines of the diff are about which row. With these, one row can be answered by itself.
      ...(isByRow(c, asks) && !isLong(diff) ? { rows: placesOf(asks, blocks) } : {}),
      ...(o.isPart === true ? { part: true } : {}),
    },
    change: change as unknown as JsonObject,
    // Rejected once, the same value from the same place does not come again. From another place it is news.
    same: { collection: `${c.space}/${c.slug}`, asks: asks.map(askKey) },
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
  };
}

/** What the owner did not want of a proposal over several rows. The same list, read again, does not bring it back. */
function refusedRows(t: Tx, c: Collection, threadId: string | undefined): Set<string> {
  const all = t
    .prepare(
      `SELECT p.change FROM proposals p LEFT JOIN threads x ON x.id = p.source ->> '$.threadId'
       WHERE p.kind = 'tracker_field' AND p.state = 'rejected' AND p.target = ?1 AND p.source ->> '$.part'
         AND (x.private_to IS NULL OR x.id = ?2)`,
    )
    .all([`${c.space}/${c.slug}`, threadId ?? null]);
  return new Set(
    all.flatMap((p) => changeOf({ change: JSON.parse(String(p['change'])) as Json }).asks.map(nameOfAsk)),
  );
}
const nameOfAsk = (a: Ask): string => canonicalJson(askKey(a));
const isSome = (asks: readonly Ask[]): asks is readonly [Ask, ...Ask[]] => asks.length > 0;

/** What changes and what the owner reads of it. Null: nothing that they have not refused already. */
export function askOwner(
  t: Tx,
  proposals: Pick<Proposals, 'queue'>,
  c: Collection,
  all: readonly Ask[],
  { runId }: { runId?: string },
): string | null {
  const run = runId === undefined ? null : readRun(t, runId);
  const refused = isByRow(c, all) ? refusedRows(t, c, run?.threadId) : null;
  const asks = refused === null ? all : all.filter((a) => !refused.has(nameOfAsk(a)));
  if (!isSome(asks)) return null;
  const asked: Asked = run === null ? {} : { threadId: run.threadId, runId: run.id, bot: run.bot };
  try {
    return proposals.queue(t, draftOf(t, c, asks, { asked }));
  } catch (e) {
    if (e instanceof XinuError && e.details?.['reason'] === 'rejected_before') return null;
    throw e;
  }
}

/** The chat and the bot that asked, for the part of a proposal. */
const askedIn = (source: JsonObject): Asked =>
  Object.fromEntries(
    (['threadId', 'runId', 'bot'] as const).flatMap((k) =>
      typeof source[k] === 'string' ? [[k, source[k]]] : [],
    ),
  );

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
  part(t, p, records) {
    // A document has one item per figure, but only corrections need field asks. Its selection uses drop.
    if (isOfDocument(p.change))
      throw new XinuError('invalid_argument', 'choose the figures to leave out on this card', {
        field: 'records',
      });
    const { space, collection, asks } = changeOf(p);
    const c = findCollection(t, space, collection);
    if (c === null)
      throw new XinuError('conflict', 'the tracker is not there any more', { reason: 'removed' });
    const own = asks.filter((a) => records.includes(a.recordId));
    if (!isSome(own) || records.some((id) => !own.some((a) => a.recordId === id)))
      throw new XinuError('invalid_argument', 'it does not ask about this row', { field: 'records' });
    const others = asks.filter((a) => !records.includes(a.recordId));
    if (!isSome(others)) return null;
    if (!isByRow(c, asks) || p.diffBlob !== undefined)
      throw new XinuError('invalid_argument', 'this proposal is answered as a whole', { field: 'records' });
    const asked = askedIn(p.source as JsonObject);
    return {
      answered: draftOf(t, c, own, { asked, isPart: true }),
      rest: draftOf(t, c, others, { asked }),
    };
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
