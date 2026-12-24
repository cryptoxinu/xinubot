import { existsSync } from 'node:fs';
import { extname, join } from 'node:path';
import type { AttachmentBlock, MessageBlock } from '@xinu/proto';
import { type Workspace, safeName } from '../../engine/workspace.ts';
import { XinuError } from '../../errors.ts';
import type { Store } from '../../store/index.ts';
import { unreadKind } from './kinds.ts';
import { readerOf } from './previews.ts';

type Attached = Pick<AttachmentBlock, 'blob' | 'name' | 'mediaType'>;
/** The newest ones of a thread are at hand; an older file can still be read by its digest. */
const MOST = 30;

/**
 * The name of an attachment under `files/in/`. It depends on the file alone, so the path that a model read in an
 * earlier run of the thread leads to the same file in this one, though each run has a workspace of its own.
 */
export function placedName({ blob, name }: Pick<Attached, 'blob' | 'name'>): string {
  const plain = safeName(name);
  const end = extname(plain);
  return `${plain.slice(0, plain.length - end.length)}-${blob.slice(0, 6)}${end}`;
}

/** What the model is told of an attachment: where it is and, when nothing here reads it, that nobody has (rule 29). */
export function whereabouts(b: Attached): string {
  const at = `at in/${placedName(b)}`;
  if (unreadKind(b.name, b.mediaType) === null) return at;
  const by = readerOf(extname(b.name));
  return `${at}, not read${by === undefined ? ': no tool here can read this kind yet' : `; ${by} reads it`}`;
}

/** Puts the attachments of the messages that the runs of this thread have taken in where the tools find them. */
export async function placeAttachments(
  o: { store: () => Store; workspaces: Workspace },
  run: { runId: string; threadId: string },
): Promise<void> {
  const root = await o.workspaces.open(run.runId);
  const rows = o.store().readTx((r) =>
    r
      .prepare(
        `SELECT blocks FROM messages WHERE thread_id = ? AND run_id IS NOT NULL AND blocks LIKE '%"attachment"%'
         ORDER BY id DESC LIMIT ${MOST}`,
      )
      .all([run.threadId]),
  );
  const files = rows
    .flatMap((m) => JSON.parse(String(m['blocks'])) as MessageBlock[])
    .filter((b) => b.type === 'attachment')
    .slice(0, MOST);
  for (const f of files) {
    const name = placedName(f);
    // One that the bot has changed since stays as it is.
    if (existsSync(join(root, 'files/in', name))) continue;
    await o.workspaces.place(run.runId, { blob: f.blob }, name).catch((e: unknown) => {
      // It was purged. Its message is about to go too.
      if (!(e instanceof XinuError) || e.code !== 'not_found') throw e;
    });
  }
}
