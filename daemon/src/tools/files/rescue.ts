import { lstatSync, mkdtempSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { putNotice } from '../../engine/health.ts';
import type { Rescue } from '../../engine/workspace.ts';
import { visible } from '../../policy/odd-characters.ts';
import type { Store } from '../../store/index.ts';
import { isThere } from './kept-places.ts';
import type { KeptFiles } from './kept.ts';
import type { ToTrash } from './trash.ts';
import { digestOf } from './tree.ts';

/** The notice about files whose only copy was in a workspace. */
export const RESCUED = 'files_rescued';

/**
 * A file under the old name is the owner's own, also when they have saved it anew since (R-588). A folder or a link there
 * says nothing about the file that had the name before.
 */
const hasOwn = (from: string): boolean => lstatSync(from, { throwIfNoEntry: false })?.isFile() === true;

/**
 * Before a workspace goes: a file of the owner whose only copy lies in it goes to the Trash, and never away (R-535). It
 * is not put back where it was, for it may be the owner who took it away. Whatever fails keeps the workspace.
 */
export async function rescueCopies(
  p: { store: Store; kept: Pick<KeptFiles, 'hasElsewhere'>; toTrash: ToTrash },
  ...[runId, copies]: Parameters<Rescue>
): Promise<void> {
  const saved: string[] = [];
  for (const { real, from } of copies) {
    // Two files of the owner with the same bytes have one copy.
    if (hasOwn(from) || !isThere(real)) continue;
    if (await p.kept.hasElsewhere(from, await digestOf(real))) continue;
    // Under the name that the owner knows it by, in a folder where nothing else can be.
    const named = join(mkdtempSync(join(dirname(real), 'rescued-')), basename(from));
    renameSync(real, named);
    await p.toTrash(named, new AbortController().signal);
    saved.push(from);
  }
  if (saved.length === 0) return;
  const names = [...new Set(saved)].map(visible).join(', ');
  p.store.tx((t) => {
    const run = t.prepare('SELECT thread_id, space FROM runs WHERE id = ?').get([runId]);
    if (run === undefined) return;
    putNotice(t, {
      ...{ code: RESCUED, threadId: String(run['thread_id']), runId },
      text: `The only copy left of this was in the workspace of a bot. It is in the Trash now: ${names}.`,
      labels: {
        spaces: [String(run['space'])],
        private: true,
        untrusted: true,
        privateSources: ['host-files'],
      },
    });
  });
}
