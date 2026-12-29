import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { isOnlyChosen } from '../tools/files/attachments.ts';
import type { Attachment } from './types.ts';

/**
 * A file goes along only when this very chat shows it: its labels are those of the chat. How large it is the store knows,
 * and whatever the call says of that counts for nothing.
 */
export function filesHere(
  r: Reader,
  files: readonly Attachment[],
  at: { runId: string; threadId: string },
): Attachment[] {
  return files.map((f, n) => {
    const there = r
      .prepare(
        `SELECT 1 FROM cards WHERE thread_id = ?1 AND kind = 'file' AND body ->> 'blob' = ?2
           UNION ALL SELECT 1 FROM messages m, json_each(m.blocks) b WHERE m.thread_id = ?1 AND b.value ->> 'blob' = ?2`,
      )
      .get([at.threadId, f.sha256]);
    const kept = r.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([f.sha256]);
    if (there === undefined || kept === undefined || isOnlyChosen(r, f.sha256, at))
      // By its place and not by its name, which can be a stranger's word and would stand in the log.
      throw new XinuError(
        'not_found',
        `this chat has no such file as attachments[${n}]; show it on a card first`,
      );
    return { name: f.name, sha256: f.sha256, size: Number(kept['size']) };
  });
}
