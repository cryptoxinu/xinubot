import assert from 'node:assert/strict';
import { renameSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import type { DaemonModule } from '../../src/host.ts';
import { coreToolsModule } from '../../src/tools/core-tools.ts';
import type { ToTrash } from '../../src/tools/files/trash.ts';
import { oneDisk } from './mac-disk.ts';
import type { WholeDaemon } from './whole-daemon.ts';

/** What the owner does in the app: names a folder, reads what was found and signs that bots may write in it. */
export async function openFolder(
  d: WholeDaemon,
  path: string,
  signs: JsonObject = {},
  hostChoice?: string,
): Promise<void> {
  const item = {
    kind: 'folder',
    path,
    access: 'write',
    space: 'personal',
    label: 'Papers',
    ...(hostChoice && { hostChoice }),
  };
  const said = await d.phone.change('POST', '/policy/pending', { items: [item] });
  const { pending } = await d.phone.call('GET', '/policy');
  const waiting = (pending as unknown as { pendingId: string; folder?: JsonObject }[]).find(
    (one) => one.pendingId === said['pendingId'],
  );
  const { folderId, copiedBy } = waiting?.folder ?? assert.fail('no folder waits');
  const key = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, kind: 'folder', folderId: folderId ?? null, path, access: 'write', space: 'personal' },
    ...{ expiresAt: d.host.clock.now() + 60_000, deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
    ...(copiedBy === undefined ? {} : { copiedBy }),
    ...signs,
  });
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: key.keyId, signature: key.sign(body) },
  });
}

/** A Trash of the test: its things lie in the data folder under another name. */
export const trashIn =
  (root: string): ToTrash =>
  (real) =>
    Promise.try(() => {
      renameSync(real, join(root, `trashed ${basename(real)}`));
    });

/** Every other part is the one that ships; only the list of disks is that of a Mac, and nothing goes to a real Trash. */
export const onOneDisk = (m: DaemonModule, root: string): DaemonModule =>
  m.name === 'core-tools'
    ? coreToolsModule({
        ...{ folder: root, volumes: oneDisk(), quarantined: () => Promise.resolve(false) },
        toTrash: trashIn(root),
      })
    : m;
