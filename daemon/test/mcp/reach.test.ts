import assert from 'node:assert/strict';
import { mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { Credentials } from '../../src/connections/types.ts';
import type { LocalServer, Place } from '../../src/mcp/config.ts';
import type { LocalServers, LocalSpec } from '../../src/mcp/local.ts';
import { Reach } from '../../src/mcp/reach.ts';
import type { Server } from '../../src/mcp/rows.ts';
import { profile } from '../../src/tools/shell/profile.ts';
import { foldersStart } from '../support/folders.ts';

const at = (folderId: string, relPath = ''): Place => ({ folderId, relPath });
/** The real folders, and a server that is asked for with the paths that were signed for it. */
async function started(t: TestContext) {
  const lab = await foldersStart(t);
  const { p, folders } = lab;
  const ask = (writePaths: Place[], readPaths: Place[] = []) => {
    const definition = {
      ...{ kind: 'local', command: 'node', args: [], env: {}, envSecretKeys: [], networkHosts: [] },
      ...{ readPaths, writePaths },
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
    return { use, made: () => made };
  };
  return { ...lab, ask };
}

test('reach.folders: a server gets the paths that were signed for it, and hears when one is closed', async (t) => {
  const { p, folders, make, add, ask } = await started(t);
  const [notes, theirs, more] = [make('notes'), make('notes/theirs'), make('more')];
  const [read, write] = [await add(notes), await add(more, 'write')];
  await add(make('taxes'));
  await add(theirs, 'read', { space: 'home' });
  mkdirSync(join(notes, 'year'));
  const { use, made } = ask([at(write)], [at(read, 'year')]);
  await use();
  assert.deepEqual([made().readRoots, made().writeRoots], [[join(notes, 'year')], [more]]);
  assert.deepEqual(
    made().owner.layers.map((l) => [l.path, l.folder]),
    [[theirs, null]],
    'no other folder of the space, and what is closed in one of its own',
  );
  const held = made().hold();
  p.tx((tx) => folders.revoke(tx, write));
  assert.equal(held.signal.aborted, true);
  assert.throws(() => made().hold(), { code: 'not_found' });
  await assert.rejects(use(), { code: 'not_found' });
});

test('reach.folders: what is closed in one of its own stays closed under another name', async (t) => {
  const { make, add, ask } = await started(t);
  const [notes, theirs] = [make('notes'), make('notes/theirs')];
  const read = await add(notes);
  await add(theirs, 'read', { space: 'home' });
  const ours = join(notes, 'ours');
  renameSync(theirs, ours);
  const { use, made } = ask([], [at(read)]);
  await use();
  assert.ok(made().owner.layers.some((l) => l.path === ours && l.folder === null));
  await assert.rejects(ask([], [at(read, 'ours')]).use(), { code: 'not_found' });
});

test('reach.folders: one for reading only, in one that the server may write, stays so', async (t) => {
  const { folders, make, add, ask } = await started(t);
  const [more, fixed, live] = [make('more'), make('more/fixed'), make('more/fixed/live')];
  const write = await add(more, 'write');
  const { use, made } = ask([at(write)]);
  await use();
  const held = made().hold();
  const reads = folders.hold('work', [write], []);
  await add(fixed, 'read');
  assert.deepEqual([held.signal.aborted, reads.signal.aborted], [true, false]);

  await use();
  assert.deepEqual(
    made().owner.layers.map((l) => [l.path, l.folder?.access]),
    [[fixed, 'read']],
  );
  const again = made().hold();
  const inner = await add(live, 'write');
  assert.equal(again.signal.aborted, false, 'one that gives more ends nothing');
  const { copy, readRoots, writeRoots, owner } = made();
  const text = profile(
    { ...{ readFiles: [], readRoots: [copy, ...readRoots], writeRoots, owner }, noStart: [], noRead: [] },
    { developer: null },
  );
  const lines = text.split('\n');
  const last = (what: string, path: string): number =>
    lines.findLastIndex((l) => l.startsWith(`(${what}`) && l.includes(`(subpath "${path}")`));
  assert.ok(last('deny file-write* file-link', fixed) > last('allow file-write*', more));
  assert.ok(last('allow file-read*', more) > last('deny file-read*', fixed), 'it is read as before');
  assert.ok(
    lines.findLastIndex((l) => l.startsWith('(deny file-write-unlink ') && l.includes(fixed)) >
      last('allow file-write*', more),
    'what lies around it keeps its name',
  );

  await assert.rejects(ask([at(write, 'fixed')]).use(), { code: 'not_found' });
  const both = ask([at(write), at(inner)]);
  await both.use();
  assert.deepEqual(both.made().writeRoots, [more, live]);
  await ask([], [at(write, 'fixed')]).use();
});
