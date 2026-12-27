import type { Json } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Tx } from '../store/index.ts';
import { JobRows } from './rows.ts';
import type { JobRow, Output } from './types.ts';

export const fileBody = ({ blob, name, note }: Output): Json => ({
  ...{ blob, name },
  ...(note === undefined ? {} : { note }),
});

/** Each file of the job on a card of its own, once, when no run is left that would show it. */
export function showFiles(t: Tx, { id, threadId, labels, outputs }: JobRow): void {
  for (const [i, output] of outputs.entries()) {
    if (output.card !== undefined) continue;
    const body = fileBody(output) as unknown as { blob: string; name: string; note?: string };
    JobRows.shown(t, id, i, t.putCard({ kind: 'file', threadId, createdBy: 'bot', labels, body }));
  }
}

/** The end of a job that went on by itself after its run: its file, or one line that there is none. */
export function tellEnd(t: Tx, id: string): void {
  const row = JobRows.in(t, id);
  if (row === null || JobRows.isWantedIn(t, row)) return;
  if (row.state === 'done') return showFiles(t, row);
  if (row.state !== 'declined' && row.state !== 'failed') return;
  const text =
    row.handoff === undefined
      ? 'The file that you wanted blacked out could not be made, and nothing was given out. Ask for it again.'
      : row.state === 'declined'
        ? 'The file that you gave back did not pass. The card with it says what was wrong.'
        : 'The file that you gave back could not be looked at. You find it on its card, as you sent it.';
  putNotice(t, { code: 'file_job_ended', threadId: row.threadId, text });
}
