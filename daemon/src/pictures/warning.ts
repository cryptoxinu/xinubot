import type { NoticePlace } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Tx } from '../store/index.ts';
import { VAULT_SCAN } from '../vault/scan-switch.ts';
import { secretsOf } from './note.ts';
import type { PictureNote, PicturePlace } from './types.ts';

export const SHOWS_SECRET = 'picture_secret';

/**
 * Tells the owner, in code, that a picture of theirs shows a secret: what became of it and where it lies. The bot is
 * asked to say so as well, but this does not hang on a model. With `VAULT_SCAN` one tap moves it into the vault (L84a).
 */
export function warnOfSecrets(
  t: Tx,
  at: PicturePlace,
  found: readonly Pick<PictureNote, 'blob' | 'hides'>[],
): void {
  const sent = t.prepare(
    `SELECT m.id FROM messages m, json_each(m.blocks) b
     WHERE m.thread_id = ? AND m.role = 'owner' AND instr(m.blocks, ?2) > 0 AND b.value ->> 'blob' = ?2
     ORDER BY m.rowid DESC LIMIT 1`,
  );
  const own = found.filter(({ blob }) => sent.get([at.threadId, blob]) !== undefined);
  if (own.length === 0) return;
  const what = secretsOf({ hides: own.flatMap((n) => n.hides) });
  const [one] = own;
  const opens =
    VAULT_SCAN.open && own.length === 1 && one !== undefined
      ? photoSheet(sent.get([at.threadId, one.blob])?.['id'], one.blob)
      : null;
  const text =
    opens !== null
      ? `A picture you sent shows ${what}, so no model gets to see it. You can move it into your vault.`
      : own.length === 1
        ? `A picture you sent shows ${what}, so no model gets to see it. The vault takes no pictures yet: this one stays in the conversation until you delete it.`
        : `${own.length} pictures you sent show ${what}, so no model gets to see them. The vault takes no pictures yet: these stay in the conversation until you delete them.`;
  // A run that begins again after a crash reads them again.
  const said = t
    .prepare(
      `SELECT 1 AS n FROM cards WHERE run_id = ? AND kind = 'notice' AND json_extract(body, '$.code') = ?
         AND json_extract(body, '$.text') = ? LIMIT 1`,
    )
    .get([at.runId, SHOWS_SECRET, text]);
  if (said === undefined)
    putNotice(t, {
      ...{ code: SHOWS_SECRET, text, threadId: at.threadId, runId: at.runId },
      ...(opens === null ? {} : { opens, actions: ['open', 'ack'] }),
    });
}

/** The sheet of the app that reads the photo again, on the owner's own device. */
const photoSheet = (message: unknown, blob: string): NoticePlace => ({
  place: 'vault_photo',
  values: { message: String(message), blob },
});
