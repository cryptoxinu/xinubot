import type { Json, JsonObject } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import { insideQuotes } from '../policy/outside-name.ts';
import type { Tx } from '../store/index.ts';
import { handoffCard, handoffWords } from './handoff.ts';
import { reviewCard, reviewWords } from './review.ts';
import { JobRows } from './rows.ts';
import type { JobRow, Output } from './types.ts';

export const fileBody = ({ blob, name, note }: Output): Json => ({
  ...{ blob, name },
  ...(note === undefined ? {} : { note }),
});

/** Of a job that waits for the owner: its card, and the same in words for an app that does not know it. */
export function askingCard(row: JobRow): {
  kind: 'redact_review' | 'file_handoff';
  body: Json;
  words: string;
} {
  if (row.review !== undefined) {
    const body = reviewCard(row, row.review);
    return { kind: 'redact_review', body: body as unknown as Json, words: reviewWords(body) };
  }
  const body = handoffCard(row);
  return { kind: 'file_handoff', body: body as unknown as Json, words: handoffWords(body) };
}
/** Notes the card that asks for the owner on the job itself, as it is made once. */
export function noteCard(t: Tx, row: JobRow, card: string): void {
  JobRows.change(t, row, {
    ...(row.review === undefined ? {} : { review: { ...row.review, card } }),
    ...(row.handoff === undefined ? {} : { handoff: { ...row.handoff, card } }),
  });
}
/** What stands on the pages is as private as they are (rule 26). */
export const labelsOfCard = ({ labels, review }: JobRow): JobRow['labels'] =>
  review === undefined ? labels : { ...labels, private: true };

/** A job that waits for the owner after the end of its run asks them by itself, once. */
export function askAlone(t: Tx, id: string): void {
  const row = JobRows.in(t, id);
  if (row?.state !== 'review' || JobRows.isWantedIn(t, row)) return;
  if (row.review?.card !== undefined || row.handoff?.card !== undefined) return;
  const { kind, body, words } = askingCard(row);
  const about = { threadId: row.threadId, createdBy: 'bot', labels: labelsOfCard(row) } as const;
  noteCard(t, row, t.putCard({ ...about, kind, body: body as never, fallback: words }));
}

/** Each file of the job on a card of its own, once, when no run is left that would show it. */
function showFiles(t: Tx, { id, threadId, labels, outputs }: JobRow): void {
  for (const [i, output] of outputs.entries()) {
    if (output.card !== undefined) continue;
    const body = fileBody(output) as unknown as { blob: string; name: string; note?: string };
    JobRows.shown(t, id, i, t.putCard({ kind: 'file', threadId, createdBy: 'bot', labels, body }));
  }
}

/** The end of a job after its run: what came of it, and one line that says so or what is missing. */
export function tellEnd(t: Tx, id: string): void {
  const row = JobRows.in(t, id);
  if (row === null || row.endedAt === null || JobRows.isWantedIn(t, row)) return;
  JobRows.heard(t, id);
  if (row.state === 'done') showFiles(t, row);
  const text = row.isReturned === true ? endOfReturned(row) : endOf(row);
  if (text === null) return;
  const code = row.state === 'done' ? 'file_job_ready' : 'file_job_ended';
  putNotice(t, { code, threadId: row.threadId, labels: row.labels, text });
}

const quoted = (name: string): string => `“${insideQuotes(name)}”`;
function endOf({ state, args, outputs, checks, fault, report }: JobRow): string | null {
  const of = args.inputs.map((i) => quoted(i.name)).join(' and ');
  switch (state) {
    case 'done': {
      const [one, ...more] = outputs;
      if (one === undefined) return `${comparedIn(report, of)} Ask here, and you hear what it is.`;
      return more.length === 0
        ? `${quoted(one.name)} is ready.`
        : `${outputs.length} files of ${of} are ready.`;
    }
    case 'declined': {
      const failed = checks.flatMap((c) => (c.ok === true ? [] : [c.name])).join(', ');
      return `There is no new file of ${of}: it was made and did not pass every check (${failed}).`;
    }
    case 'failed':
      return `There is no new file of ${of}: ${(fault?.message ?? 'the work on it failed').replace(/\.$/, '')}.`;
    case 'cancelled':
      return `There is no new file of ${of}. The request for an answer ended before the work was done.`;
    // The owner was told by a notice of its own, or it is not over.
    case 'unknown':
    case 'queued':
    case 'running':
    case 'review':
    case 'stopping':
      return null;
  }
}
/** A comparison makes no file. */
function comparedIn(report: JsonObject | undefined, of: string): string {
  const count = ['added', 'removed', 'changed']
    .map((k) => report?.[k])
    .reduce((n: number, all) => n + (Array.isArray(all) ? all.length : 0), 0);
  return `${of} are compared: ${count === 0 ? 'no page is different' : `${count} ${count === 1 ? 'page is' : 'pages are'} different`}.`;
}
/** Its card shows a file that came back, with what the checks have said of it. */
const endOfReturned = ({ state }: JobRow): string | null =>
  state === 'declined'
    ? 'The file that you gave back did not pass. The card with it says what was wrong.'
    : state === 'failed'
      ? 'The file that you gave back could not be looked at. You find it on its card, as you sent it.'
      : null;
