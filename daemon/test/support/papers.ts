import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { noticeActs } from '../../src/gateway/ports.ts';
import { cardRecord } from '../../src/store/index.ts';
import { sha256 } from '../../src/tools/files/hash.ts';
import type { Called } from '../../src/tools/types.ts';
import { type CoreTools, coreTools, words } from './core-tools.ts';
import type { AtWork } from './engine-start.ts';

export interface Papers extends CoreTools {
  folderId: string;
  path: (name: string) => string;
  /** Writes the whole of a file as a bot does that has read it. */
  write: (w: AtWork, name: string, content: string) => Promise<Called>;
  notices: (code: string) => { id: string; state: string; body: JsonObject }[];
  rows: () => Record<string, unknown>[];
  /** The owner presses Undo on the newest notice, or on this one, and it is done. */
  undo: (o?: { all?: boolean; card?: string | undefined }) => Promise<void>;
}
/** One folder that the owner opened for writing. */
export async function papers(
  t: TestContext,
  { signs, ...o }: Parameters<typeof coreTools>[1] & { signs?: JsonObject } = {},
): Promise<Papers> {
  const x = await coreTools(t, o);
  mkdirSync(join(x.owner, 'papers'));
  const folderId = await x.addFolder(join(x.owner, 'papers'), 'write', signs === undefined ? {} : { signs });
  const path = (name: string): string => join(x.owner, 'papers', name);
  const notices = (code: string) => x.p.cards('notice').filter((c) => c.body['code'] === code);
  return Object.assign(x, {
    ...{ folderId, path, notices },
    write: (w: AtWork, name: string, content: string) =>
      x.call(w, 'files_write', {
        ...{ op: 'write', path: path(name), content },
        ...(existsSync(path(name)) ? { expectedSha256: sha256(readFileSync(path(name))) } : {}),
      }),
    rows: () => x.p.read((r) => r.prepare('SELECT * FROM kept_files ORDER BY id').all()),
    undo: async ({ all = false, card: named }: { all?: boolean; card?: string | undefined } = {}) => {
      const id = named ?? notices('files_changed').at(-1)?.id ?? assert.fail('no notice');
      x.p.tx((tx) => {
        const card = cardRecord(tx.prepare('SELECT * FROM cards WHERE id = ?').get([id]) ?? assert.fail());
        const { act } = noticeActs.get('files_changed') ?? assert.fail();
        if (act(tx, card, all ? 'undo_all' : 'undo', x.p.context()) === 'final' && card.state === 'open')
          tx.updateCard(id, { state: 'resolved', resolvedBy: x.p.phone.deviceId });
      });
      await x.p.port('fileParts').kept.resume();
    },
  });
}
export const isFree = (c: Called): void => {
  assert.deepEqual([c.isError, c.wait], [false, undefined], words(c));
};
