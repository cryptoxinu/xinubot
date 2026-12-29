import type { VaultChip } from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Host } from '../host.ts';
import { NONE } from '../tools/labels.ts';
import type { Tx } from '../store/index.ts';
import { nameOfFile, newOp } from './attachments.ts';
import { standIn } from './chip.ts';
import type { Intake, Taken } from './intake.ts';
import { sealFile } from './sealed-file.ts';
import { vaultChanged } from './visibility.ts';

export interface NewFile {
  space: string;
  threadId: string;
  runId: string;
  file: { name: string; type: string; data: Uint8Array };
}
/** Keeps a file that code of ours has made, as an item of the vault (L82, rule 31). */
export interface KeepsFiles {
  /** `begins` is called right before it is written. `name`: what stands for the item in a text. */
  keep(o: NewFile, begins: () => void): Promise<{ item: string; name: string }>;
}
declare module '../host.ts' {
  interface PortMap {
    vaultFiles: KeepsFiles;
  }
}

const SHOWN = 'vault_item';
/** One line in the talk that opens an item on the owner's own device. No value is in it. */
export function putItemNotice(
  t: Tx,
  { item, text, threadId, runId }: { item: string; text: string; threadId: string; runId: string },
): void {
  const isThere = t
    .prepare(
      `SELECT 1 FROM cards WHERE run_id = ? AND kind = 'notice' AND state = 'open'
         AND json_extract(body, '$.opens.place') = '${SHOWN}' AND json_extract(body, '$.opens.id') = ? LIMIT 1`,
    )
    .get([runId, item]);
  if (isThere !== undefined) return;
  putNotice(t, {
    ...{ code: SHOWN, text, threadId, runId, actions: ['open', 'ack'], opens: { place: SHOWN, id: item } },
    labels: { ...NONE, private: true, privateSources: ['vault'] },
  });
}

export const keepsFiles = (o: {
  host: () => Host;
  intake: Intake;
  write: (t: Tx, space: string, taken: Taken) => VaultChip[];
}): KeepsFiles => ({
  async keep({ space, threadId, runId, file }, begins) {
    const title = nameOfFile(file.name);
    const sealed = sealFile(file.data, { name: title, type: file.type });
    const input = { space, thread: threadId, op: newOp() };
    const typed = { kind: 'note' as const, title, fields: [] };
    const taken = await o.intake.takeTyped(input, typed, { file: sealed, isAttached: true });
    try {
      begins();
      const chip = o.host().store.tx((t) => {
        const [its] = o.write(t, space, taken);
        if (its === undefined) throw new Error('nothing was kept');
        vaultChanged(t, its, taken.items[0]?.version ?? 1);
        const name = standIn(its.kind, its.title, its.hint);
        putItemNotice(t, {
          item: its.item,
          text: `${name} is filled in and lies in your vault.`,
          threadId,
          runId,
        });
        return { item: its.item, name };
      });
      return chip;
    } catch (e) {
      await o.intake.undo(taken);
      throw e;
    }
  },
});
