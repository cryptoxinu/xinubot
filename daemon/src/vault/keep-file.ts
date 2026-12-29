import { putNotice } from '../engine/health.ts';
import { NONE } from '../tools/labels.ts';
import type { Tx } from '../store/index.ts';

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
