import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import type { Host } from '../../src/host.ts';
import { onPolicyConfirm } from '../../src/policy/index.ts';
import { StoredFolders } from '../../src/tools/paths/folders.ts';
import { FileGuard } from '../../src/tools/paths/guard.ts';
import { GONE, onEnd } from './on-end.ts';
import type { PolicyTest } from './policy-start.ts';
import { changesStart, stage } from './policy-changes.ts';
import type { Signer } from './signer.ts';

/** A folder of the owner that is gone when the test ends, by its real path. */
export function ownerRoot(t: TestContext): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'xinu-owner-')));
  onEnd(t, () => rmSync(root, GONE));
  return root;
}

/** What the owner does in the app: names a folder, reads what it means and signs it. */
export const folderAdder =
  (p: PolicyTest) =>
  async (
    path: string,
    access: 'read' | 'write' = 'read',
    o: { space?: string; label?: string; by?: Signer; signs?: JsonObject } = {},
  ): Promise<string> => {
    const { space = 'work', label = 'Papers', by = p.phone } = o;
    const { pendingId } = await stage(p, { kind: 'folder', path, access, space, label });
    const row = p.read((r) =>
      r.prepare("SELECT json_extract(source, '$.item') AS item FROM proposals WHERE id = ?").get([pendingId]),
    );
    const { folderId, copiedBy } = JSON.parse(String(row?.['item'])) as {
      folderId: string;
      copiedBy?: string;
    };
    const found = copiedBy === undefined ? {} : { copiedBy };
    const body = { kind: 'folder', folderId, path, access, space, ...found, ...o.signs };
    await p.signedRoute('POST /policy/confirm', body, { by });
    return folderId;
  };

/** The real store, policy and signatures, with the folders and the path guard on top. */
export async function foldersStart(t: TestContext, wire: (h: Host) => void = () => undefined) {
  const made: { folders?: StoredFolders } = {};
  const { p, devices } = await changesStart(t, (h) => {
    onPolicyConfirm('folder', '', (tx, item) => made.folders?.confirm(tx, item));
    wire(h);
  });
  const folders = new StoredFolders({
    ...{ read: (fn) => p.read(fn), clock: p.clock, dataRoot: p.f.dir.root },
    tell: () => p.port('hostRules').tell(),
  });
  made.folders = folders;
  const owner = ownerRoot(t);
  const guard = new FileGuard({
    dataRoot: p.f.dir.root,
    spaceOf: (runId) => p.run(runId).space,
    layers: (space) => folders.layers(space),
  });
  const add = folderAdder(p);
  const make = (path: string): string => {
    mkdirSync(join(owner, path), { recursive: true });
    return join(owner, path);
  };
  return { p, devices, folders, guard, owner, add, make };
}
