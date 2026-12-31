import type { VaultChip } from '@xinu/proto';
import type { Host } from '../host.ts';
import type { Tx } from '../store/index.ts';
import { nameOfFile, newOp } from '../vault/attachments.ts';
import { standIn } from '../vault/chip.ts';
import type { Intake, Taken } from '../vault/intake.ts';
import { type KeepsFiles, putItemNotice } from '../vault/keep-file.ts';
import { sealFile } from '../vault/sealed-file.ts';
import { vaultChanged } from '../vault/visibility.ts';

/** Files that code of ours has made go into the vault by the same intake as those of the owner. */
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
