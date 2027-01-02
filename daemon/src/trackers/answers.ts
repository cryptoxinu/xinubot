import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Clock } from '../ports.ts';
import type { Tx } from '../store/index.ts';
import { FIGURES } from '../voices/claims.ts';
import { isApproved } from './drafts.ts';
import { staleFigures, usableFigure } from './metrics.ts';
import { findCollection, findRow, liveRows, revisionsOf } from './rows.ts';
import type { RecordStore } from './store.ts';
import { type RowOf, isEmpty, textOf } from './types.ts';
import { folded } from './values.ts';

const ANSWERS = 'answers';
const MOST_HITS = 8;
/** After so many days an answer is shown again before it is used (rule 37). */
const OLD_DAYS = 180;
const DAY_MS = 86_400_000;
/** The fields that an answer consists of. A count of its uses makes no other one of it. */
const CONTENT = ['text', 'kind', 'metric', 'unit', 'period', 'file', 'status', 'as_of', 'sensitive'];

/** An answer as somebody has seen it. */
export interface AnswerRef {
  recordId: string;
  rev: number;
}
export interface AnswerHit {
  ref: AnswerRef;
  topic: string;
  variant: string;
  kind: string;
  /** Of a figure none: it is the approved one of the moment in which it is used. */
  text: string;
  asOf: string;
  /** It is so old that the owner sees it again before it is used. */
  old: boolean;
  sensitive: boolean;
}
/** An approved answer with all that says what it is. */
export interface KnownAnswer extends AnswerHit {
  metric: string;
  unit: string;
  period: string;
}
export interface AnswerQuestion {
  label: string;
  kind: string;
  options?: string[];
}
export type AnswerValue =
  | { text: string; asOf: string; old: boolean; unit?: string; period?: string }
  | { gone: 'changed' | 'not_approved' | 'no_approved_figure' };

/** What the owner has approved to say, for whoever fills in a form for them (R-177). A read needs no transaction of its own. */
export interface Answers {
  /** By the words of the question, at most 8, the best first. */
  find(r: Reader, space: string, q: AnswerQuestion & { maxChars?: number }): AnswerHit[];
  /** Only an answer that the owner has signed for this same question before. */
  paired(r: Reader, space: string, q: AnswerQuestion): AnswerRef | null;
  value(r: Reader, space: string, ref: AnswerRef): AnswerValue;
  /** Every one that the owner has approved. */
  approved(r: Reader, space: string): KnownAnswer[];
  /** Keeps a new answer as a draft. One that is approved already stands, and the new text waits for the owner. */
  learn(
    t: Tx,
    a: { space: string; label: string; text: string; errandId: string; labels: Labels },
  ): AnswerRef;
  /** The owner has signed this answer for this question on a device. */
  pair(t: Tx, ref: AnswerRef, q: AnswerQuestion, by: { signedBy: string; labels: Labels }): void;
}

const plain = (text: string): string =>
  folded(text)
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
/** The question as one line, in which its case, its signs and the order of its options do not count. */
export const questionLine = (q: AnswerQuestion): string =>
  `${plain(q.kind)}: ${plain(q.label)}${
    q.options === undefined || q.options.length === 0 ? '' : ` / ${q.options.map(plain).sort().join(' / ')}`
  }`;
const linesOf = (row: RowOf): string[] =>
  textIn(row, 'asked_as')
    .split('\n')
    .filter((l) => l !== '');
const textIn = (row: RowOf, field: string): string => textOf(row.data[field]);
const wordsIn = (text: string): Set<string> =>
  new Set(
    plain(text)
      .split(' ')
      .filter((w) => w.length > 2),
  );

export function answersOf(o: { store: RecordStore; clock: Clock }): Answers {
  const rowsIn = (r: Reader, space: string): RowOf[] =>
    findCollection(r, space, ANSWERS) === null ? [] : liveRows(r, { space, slug: ANSWERS });
  const rowOf = (r: Reader, space: string, id: string): RowOf | null => {
    const row = findRow(r, id);
    const isOne = row !== null && row.space === space && row.collection === ANSWERS && row.deletedAt === null;
    return isOne ? row : null;
  };
  const isOld = (asOf: string): boolean =>
    asOf === '' || o.clock.now() - Date.parse(`${asOf}T00:00:00Z`) > OLD_DAYS * DAY_MS;
  const hitOf = (row: RowOf): AnswerHit => ({
    ref: { recordId: row.id, rev: row.rev },
    ...{ topic: textIn(row, 'topic'), variant: textIn(row, 'variant'), kind: textIn(row, 'kind') },
    ...{ text: textIn(row, 'kind') === 'figure' ? '' : textIn(row, 'text'), asOf: textIn(row, 'as_of') },
    old: isOld(textIn(row, 'as_of')),
    sensitive: !['', 'no'].includes(textIn(row, 'sensitive')),
  });

  return {
    find(r, space, q) {
      const asked = wordsIn(q.label);
      const share = (text: string): number => {
        const there = wordsIn(text);
        return asked.size === 0 ? 0 : [...asked].filter((w) => there.has(w)).length / asked.size;
      };
      const line = questionLine(q);
      return rowsIn(r, space)
        .filter((x) => isApproved(x.data) && (q.kind !== 'file' || textIn(x, 'kind') === 'file'))
        .filter((x) => q.maxChars === undefined || textIn(x, 'text').length <= q.maxChars)
        .map((row) => {
          const fitsOne = q.options?.some((x) => plain(x) === plain(textIn(row, 'text'))) === true;
          const points =
            (linesOf(row).includes(line) ? 10 : 0) +
            3 * share(textIn(row, 'topic')) +
            2 * share(textIn(row, 'asked_as')) +
            share(textIn(row, 'text'));
          return { row, points: points === 0 ? 0 : points + (fitsOne ? 1 : 0) };
        })
        .filter((x) => x.points > 0)
        .sort((a, b) => b.points - a.points || (a.row.id < b.row.id ? -1 : 1))
        .slice(0, MOST_HITS)
        .map(({ row }) => hitOf(row));
    },

    approved: (r, space) =>
      rowsIn(r, space)
        .filter((x) => isApproved(x.data))
        .map((row) => ({
          ...hitOf(row),
          ...{ metric: textIn(row, 'metric'), unit: textIn(row, 'unit'), period: textIn(row, 'period') },
        })),

    paired(r, space, q) {
      const line = questionLine(q);
      const row = rowsIn(r, space).find((x) => isApproved(x.data) && linesOf(x).includes(line));
      return row === undefined ? null : { recordId: row.id, rev: row.rev };
    },

    value(r, space, ref) {
      const row = rowOf(r, space, ref.recordId);
      if (row === null) return { gone: 'changed' };
      if (!isApproved(row.data)) return { gone: 'not_approved' };
      const since = revisionsOf(r, row.id).filter((x) => x.rev > ref.rev);
      if (since.some((x) => x.after === null || Object.keys(x.after).some((f) => CONTENT.includes(f))))
        return { gone: 'changed' };
      const [kind, asOf] = [textIn(row, 'kind'), textIn(row, 'as_of')];
      if (kind === 'file') return { text: textIn(row, 'file'), asOf, old: isOld(asOf) };
      if (kind !== 'figure') return { text: textIn(row, 'text'), asOf, old: isOld(asOf) };
      const same = (x: RowOf, f: string): boolean => plain(textIn(x, f)) === plain(textIn(row, f));
      const c = findCollection(r, space, FIGURES);
      if (c === null) return { gone: 'no_approved_figure' };
      const stale = staleFigures(r, space);
      const figure = liveRows(r, c).find(
        (x) =>
          usableFigure(c, x.data) &&
          !stale.has(x.id) &&
          ['metric', 'unit', 'period'].every((f) => same(x, f)),
      );
      if (figure === undefined || isEmpty(figure.data['value'])) return { gone: 'no_approved_figure' };
      const day = textIn(figure, 'as_of');
      return {
        ...{ text: textIn(figure, 'value'), asOf: day, old: isOld(day) },
        ...{ unit: textIn(figure, 'unit'), period: textIn(figure, 'period') },
      };
    },

    learn(t, { space, label, text, errandId, labels }) {
      const topic = plain(label).slice(0, 200);
      const now = o.clock.now();
      const from = { kind: 'errand', ref: errandId, digest: '', observedAt: now } as const;
      const { record } = o.store.write(t, {
        ...{ space, collection: ANSWERS, key: { topic, variant: text.length <= 120 ? 'one_line' : 'long' } },
        values: { text, kind: 'fact' },
        ...{ origin: labels.untrusted ? 'untrusted' : 'agent', labels },
        evidence: [from, { ...from, field: 'text' }],
      });
      return { recordId: record.id, rev: record.rev };
    },

    pair(t, ref, q, { signedBy, labels }) {
      const space = findRow(t, ref.recordId)?.space ?? '';
      const row = rowOf(t, space, ref.recordId);
      if (row === null) throw new XinuError('not_found', 'there is no such answer');
      const line = questionLine(q);
      if (linesOf(row).includes(line)) return;
      const now = o.clock.now();
      o.store.write(t, {
        ...{ space, collection: ANSWERS, key: {}, recordId: row.id, origin: 'owner', deviceId: signedBy },
        // The owner has signed the pair, and the words of the question stay those of a page.
        ...{ labels, values: { asked_as: [...linesOf(row), line].join('\n') } },
        evidence: [{ kind: 'owner', ref: signedBy, digest: '', observedAt: now }],
      });
    },
  };
}
