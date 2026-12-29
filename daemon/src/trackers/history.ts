import type { Json, JsonObject, RecordHistoryAnswer, RecordRevision } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { GUESS, KIND } from './proposals.ts';
import { type Revision, findCollection, findRow, isBlank, isGone, revisionsOf, titleOf } from './rows.ts';
import { type Evidence, type Values, isEmpty } from './types.ts';
import { holdsGone, nextToUndo } from './undo.ts';
import { shown } from './values.ts';

const PAGE = 50;
const GONE = '(deleted)';
/** Nothing is an empty text: each app has a word of its own for it. */
const inWords = (v: Json | undefined): string => (isGone(v) ? GONE : isEmpty(v) ? '' : shown(v));

/** What was changed in one row, by whom, and where each value was from (rule 33). The newest first. */
export function historyOf(
  r: Reader,
  id: string,
  o: { after?: number; deviceId: string },
): RecordHistoryAnswer {
  const row = findRow(r, id);
  if (row === null) throw new XinuError('not_found', 'there is no such row');
  const all = revisionsOf(r, id);
  const undoes = new Map(all.flatMap((x) => (x.undoneBy === null ? [] : [[x.undoneBy, x.rev] as const])));
  const last = nextToUndo(all);
  const from = all.toReversed().filter((x) => o.after === undefined || x.rev < o.after);
  const page = from.slice(0, PAGE);
  const next = page.at(-1)?.rev;
  return {
    ...{ id, space: row.space, tracker: row.collection },
    title: titleOf(findCollection(r, row.space, row.collection), row.data),
    ...{ rev: row.rev, removed: row.deletedAt !== null },
    ...(last === null || holdsGone(last) ? {} : { canUndo: last.rev }),
    revisions: page.map((x) => ({
      ...revisionFor(r, x, undoes.get(x.id), o.deviceId),
      ...(x === last && x.rev === row.rev && !holdsGone(x) ? togetherWith(r, x) : {}),
    })),
    ...(next !== undefined && from.length > page.length ? { next } : {}),
  };
}

/** How many rows one change wrote, when it was more than this one. */
function togetherWith(r: Reader, { changeId }: Revision): { together?: number } {
  const n = r
    .prepare('SELECT count(DISTINCT record_id) AS n FROM record_history WHERE change_id = ?')
    .get([changeId])?.['n'];
  return Number(n) > 1 ? { together: Number(n) } : {};
}

function revisionFor(r: Reader, x: Revision, undoes: number | undefined, deviceId: string): RecordRevision {
  const fields = isBlank(x)
    ? []
    : [...new Set([...Object.keys(x.before ?? {}), ...Object.keys(x.after ?? {})])];
  const side = (v: Values | null, f: string): Json => v?.[f] ?? null;
  return {
    ...{ rev: x.rev, at: x.at, by: whoOf(r, x), origin: x.origin, undone: x.undoneBy !== null },
    change:
      undoes !== undefined
        ? 'undone'
        : x.before === null
          ? 'added'
          : x.after === null
            ? 'removed'
            : 'changed',
    changes: fields.map((field) => {
      const [before, after] = [side(x.before, field), side(x.after, field)];
      return {
        ...{ field, was: inWords(before), now: inWords(after) },
        ...{ before: isGone(before) ? null : before, after: isGone(after) ? null : after },
      };
    }),
    evidence: x.evidence.flatMap((e) => evidenceFor(r, e, deviceId)),
    ...(undoes === undefined ? {} : { undoes }),
    ...(isBlank(x) ? { gone: true } : {}),
  };
}

/** Who made it, in words. The run says which bot, and a device its name. */
function whoOf(r: Reader, x: Revision): string {
  if (x.deviceId !== null) {
    const name = r.prepare('SELECT name FROM devices WHERE id = ?').get([x.deviceId])?.['name'];
    return typeof name === 'string' ? `You, on ${name}` : 'You';
  }
  // Of all that is the owner's only what a followed sheet brings has neither a device nor a run (L94).
  if (x.runId === null && x.origin === 'owner') return 'Your sheet';
  // And of one that they share, whoever wrote in it, what it brings is from others.
  if (x.runId === null && x.origin === 'untrusted') return 'A sheet that you share';
  const bot =
    x.runId === null ? undefined : r.prepare('SELECT bot FROM runs WHERE id = ?').get([x.runId])?.['bot'];
  return typeof bot === 'string' ? bot : 'Xinu Bot';
}

function evidenceFor(r: Reader, e: Evidence, deviceId: string): RecordRevision['evidence'] {
  // A row that a program damaged says less and is no reason to show nothing.
  if (typeof e !== 'object' || typeof e.ref !== 'string' || !Object.hasOwn(KIND, e.kind)) return [];
  const line = e.kind === 'file' ? /:(\d+)$/.exec(e.ref)?.[1] : undefined;
  const said =
    e.isGuess === true
      ? GUESS
      : `${KIND[e.kind]}${e.senderDomain === undefined ? '' : ` from ${e.senderDomain}`}${line === undefined ? '' : `, row ${line}`}`;
  // The words of a chat that is private to another device are not led to.
  const at =
    e.kind === 'owner'
      ? r
          .prepare(
            `SELECT m.id, m.thread_id FROM messages m JOIN threads t ON t.id = m.thread_id
             WHERE m.id = ?1 AND (t.private_to IS NULL OR t.private_to = ?2)`,
          )
          .get([e.ref, deviceId])
      : undefined;
  return [
    {
      ...{ kind: e.kind, ref: e.ref, says: said, observedAt: e.observedAt },
      ...(e.field === undefined ? {} : { field: e.field }),
      ...(at === undefined ? {} : { messageId: String(at['id']), threadId: String(at['thread_id']) }),
    },
  ];
}

/** A row for a screen: its values as they are kept, and in words. */
export const inWordsOf = (data: Values): JsonObject =>
  Object.fromEntries(Object.entries(data).map(([k, v]) => [k, inWords(v)]));
