import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import type { LocalServer, Place } from '../../src/mcp/config.ts';
import type { LocalServers, LocalSpec } from '../../src/mcp/local.ts';
import { Reach } from '../../src/mcp/reach.ts';
import type { Server } from '../../src/mcp/rows.ts';
import { foldersStart } from '../support/folders.ts';

test('reach.folders: a server gets the paths that were signed for it, and hears when one is closed', async (t) => {
  const { p, folders, make, add } = await foldersStart(t);
  const [notes, theirs, more] = [make('notes'), make('notes/theirs'), make('more')];
  const [read, write] = [await add(notes), await add(more, 'write')];
  await add(make('taxes'));
  await add(theirs, 'read', { space: 'home' });
  mkdirSync(join(notes, 'year'));
  const at = (folderId: string, relPath = ''): Place => ({ folderId, relPath });
  const definition = {
    ...{ kind: 'local', command: 'node', args: [], env: {}, envSecretKeys: [], networkHosts: [] },
    ...{ readPaths: [at(read, 'year')], writePaths: [at(write), at(read)].slice(0, 1) },
  } as unknown as LocalServer;
  let made!: LocalSpec;
  const locals = {
    use: async (_: string, spec: () => Promise<LocalSpec>) => void (made = await spec()),
  } as unknown as LocalServers;
  const reach = new Reach({
    ...{ locals, folders: () => folders, data: p.f.dir.root, http: {} as never },
    copies: { check: () => Promise.resolve(true), pathOf: () => '/copy' } as never,
    ...{ onChanged: () => undefined, onSpoiled: () => undefined },
  });
  const server = {
    ...{ server: 'mine', space: 'work', digest: 'd', definition, asks: [], account: { binding: 1 } },
  } as unknown as Server;
  const use = () =>
    reach.use(server, { entry: () => null } as unknown as Credentials, { signal: t.signal }, () =>
      Promise.resolve(),
    );
  await use();
  assert.deepEqual([made.readRoots, made.writeRoots], [[join(notes, 'year')], [more]]);
  assert.deepEqual(
    made.owner.layers.map((l) => [l.path, l.folder]),
    [[theirs, null]],
    'no other folder of the space, and what is closed in one of its own',
  );
  const held = made.hold();
  p.tx((tx) => folders.revoke(tx, write));
  assert.equal(held.signal.aborted, true);
  assert.throws(() => made.hold(), { code: 'not_found' });
  await assert.rejects(use(), { code: 'not_found' });
});
