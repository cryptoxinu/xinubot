import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { watchFaults } from '../../src/engine/fault.ts';
import { PinnedCopies } from '../../src/mcp/pinned-copy.ts';
import { ownerOf } from '../support/mcp-owner.ts';
import { until } from '../support/model-lab.ts';
import { onEnd } from '../support/on-end.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';
import {
  type Lab,
  TWO,
  accept,
  copies,
  importFolder,
  installed,
  lab,
  put,
  rights,
  shown,
  skill,
  skillsOn,
  turnOn,
  waiting,
} from './support.ts';

/** Holds an import once its files are copied and before its row is there. */
function heldImport(t: TestContext) {
  const [there, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  watchFaults((point) => {
    if (point !== 'plug_in_copied') return;
    there.resolve();
    return go.promise;
  });
  const end = (): void => {
    watchFaults(null);
    go.resolve();
  };
  onEnd(t, end);
  return { there: there.promise, end };
}
/** Adds a server of the owner's own folder `server`, which is called as the plug-in is. */
const addServer = (x: Lab): Promise<{ id: string }> => {
  put(join(x.papers, 'server'), { 'server.js': 'serve()' });
  return ownerOf(x.d).add({
    mcpServers: { 'garden-helper': { command: 'node', args: ['server.js'] } },
    folder: { folderId: x.folderId, relPath: 'server' },
  });
};
/** The id that the server has, and whether its copy lies there. */
function serverNow(d: WholeDaemon): { id: string; isThere: boolean } {
  const [row, ...more] = d.rows(
    "SELECT config ->> '$.server' AS id, config ->> '$.digest' AS digest FROM accounts WHERE kind = 'mcp'",
  );
  assert.equal(more.length, 0);
  const [id, digest] = [String(row?.['id']), String(row?.['digest'])];
  return { id, isThere: existsSync(join(d.root, 'extensions', id, digest, 'server.js')) };
}
const plugInIsThere = (d: WholeDaemon, id: string, digest: string): boolean =>
  existsSync(join(d.root, 'extensions', id, digest, 'skills/sowing/SKILL.md'));

test('names.apart: a server that is added while a plug-in of the same name is imported leaves both whole', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const held = heldImport(t);
  const importing = importFolder(x, 'garden', TWO);
  await held.there;
  await addServer(x);
  held.end();
  const { state, report } = await importing;
  assert.equal(state, 'ready', JSON.stringify(report));
  assert.deepEqual([report.id, serverNow(d)], ['garden-helper', { id: 'garden-helper-2', isThere: true }]);
  assert.ok(plugInIsThere(d, report.id, report.digest));

  // The end of one takes nothing from the other.
  await accept(d, report.proposalId);
  await d.phone.change('DELETE', '/extensions/garden-helper', {});
  assert.deepEqual(
    [existsSync(join(d.root, 'extensions/garden-helper')), serverNow(d).isThere],
    [false, true],
  );
});

test('names.apart: a plug-in that is imported while a server of the same name is copied leaves both whole', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const [there, go] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  onEnd(t, () => go.resolve());
  const real = Reflect.get(PinnedCopies.prototype, 'copy') as PinnedCopies['copy'];
  t.mock.method(
    PinnedCopies.prototype,
    'copy',
    async function (this: PinnedCopies, ...given: Parameters<PinnedCopies['copy']>) {
      const [, , definition] = given;
      if (definition !== null) {
        there.resolve();
        await go.promise;
      }
      return await real.apply(this, given);
    },
  );
  const adding = addServer(x);
  await there.promise;
  const { state, report } = await importFolder(x, 'garden', TWO);
  assert.equal(state, 'ready', JSON.stringify(report));
  go.resolve();
  const { id } = await adding;
  assert.deepEqual([report.id, serverNow(d)], ['garden-helper-2', { id: 'garden-helper', isThere: true }]);
  // The server goes, and the plug-in stays.
  await ownerOf(d).remove(id);
  await until('the server is gone', () => !existsSync(join(d.root, 'extensions/garden-helper')));
  assert.ok(plugInIsThere(d, report.id, report.digest));
});

test('remove.complete: Remove while an update of the same plug-in is read ends both', async (t) => {
  const x = await lab(t);
  const { d } = x;
  const report = await installed(x, 'garden', TWO);
  await turnOn(d, report, 'sowing');
  const held = heldImport(t);
  const importing = importFolder(x, 'garden', { ...TWO, 'skills/weeding/SKILL.md': skill('weeding') });
  await held.there;
  const removing: Promise<JsonObject> = d.phone.change('DELETE', '/extensions/garden-helper', {});
  await until('the rows are gone', () => d.rows('SELECT id FROM extensions').length === 0);
  held.end();
  const [late] = await Promise.all([importing, removing]);
  assert.deepEqual([late.state, late.report.error], ['failed', 'conflict']);
  assert.deepEqual(
    [copies(d), await shown(d), await waiting(d), await skillsOn(d), rights(d)],
    [[], [], [], [], []],
  );
});
