import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { startFixtureWeb } from '../support/fixture-web.ts';
import { until } from '../support/model-lab.ts';
import { zipOf } from '../support/old-assistant.ts';
import { onOneDisk } from '../support/open-folder.ts';
import { wholeDaemon } from '../support/whole-daemon.ts';
import { blob, commit, nameOf, packOf, serveMade, tree } from './git-web.ts';
import {
  TWO,
  copies,
  ended,
  lab,
  notices,
  readImport,
  said,
  shown,
  skill,
  upload,
  waiting,
} from './support.ts';

const ARCHIVE = zipOf(Object.entries(TWO).map(([name, data]) => ({ name, data })));

test('import.crash: a kill in the middle leaves one import, one copy and one question', async (t) => {
  for (const point of ['plug_in_unpacked', 'plug_in_copied', 'plug_in_told'])
    await t.test(point, async (t) => {
      const { d } = await lab(t);
      const source = { kind: 'archive', blob: await upload(d, ARCHIVE) };
      d.phone.drop();
      const first = await d.asProcess({ XINU_FAULT: `${point}:1` });
      const clientOpId = randomUUID();
      const post = async (): Promise<string> =>
        said(
          await d.phone.call('POST', '/imports', { clientOpId, kind: 'extension', input: { source } }),
          'importId',
        );
      await post().catch(() => undefined);
      assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });

      d.phone.drop();
      const second = await d.asProcess();
      // The phone may have had no answer, so it sends the same again.
      const { state, report } = await ended(d, await post());
      assert.equal(state, 'ready', JSON.stringify(report));
      assert.deepEqual(
        (await waiting(d)).map((p) => p.id),
        [report.proposalId],
      );
      assert.deepEqual(
        (await shown(d)).map((p) => [p.state, p.digest]),
        [['offered', report.digest]],
      );
      assert.deepEqual(copies(d), [`garden-helper/${report.digest}`]);
      const scratch = join(d.root, 'workspaces', '.plug-ins');
      assert.deepEqual(existsSync(scratch) ? readdirSync(scratch) : [], []);
      await second.helper.call('daemon.shutdown', {});
      await second.ended;
      assert.equal(d.rows("SELECT id FROM imports WHERE kind = 'extension'").length, 1);
    });
});

test('import.crash: what has ended Xinu Bot twice does not begin a third time by itself', async (t) => {
  const { d } = await lab(t);
  const source = { kind: 'archive', blob: await upload(d, ARCHIVE) };
  const clientOpId = randomUUID();
  const post = async (): Promise<string> =>
    said(
      await d.phone.call('POST', '/imports', { clientOpId, kind: 'extension', input: { source } }),
      'importId',
    );
  for (let n = 0; n < 2; n++) {
    d.phone.drop();
    const one = await d.asProcess({ XINU_FAULT: 'plug_in_unpacked:1' });
    // The second time the import goes on by itself, and may have ended the program before it is asked.
    await post().catch(() => undefined);
    assert.deepEqual(await one.ended, { code: null, signal: 'SIGKILL' });
  }
  d.phone.drop();
  // The same would happen again, and does not, as nothing of it is unpacked.
  const third = await d.asProcess({ XINU_FAULT: 'plug_in_unpacked:1' });
  const { state, report } = await ended(d, await post());
  assert.equal(state, 'failed');
  assert.match(report.message ?? '', /has ended twice while it read this/);
  assert.deepEqual([copies(d), await waiting(d)], [[], []]);
  await third.helper.call('daemon.shutdown', {});
  await third.ended;
  // The owner can still ask for it.
  d.phone.drop();
  const last = await d.asProcess();
  const again = await readImport(d, { kind: 'archive', blob: await upload(d, ARCHIVE) });
  assert.equal(again.state, 'ready', JSON.stringify(again.report));
  await last.helper.call('daemon.shutdown', {});
  await last.ended;
});

test('import.crash: a stop in good order counts as no crash, however often', async (t) => {
  const web = await startFixtureWeb(t);
  const at = 'github.com/someone/garden';
  const refs = `${at}/info/refs`;
  const file = blob(skill('small'));
  const root = tree(['100644', 'SKILL.md', nameOf(file)]);
  const top = commit(root);
  web.set(refs, { stall: 'start' });
  let { d } = await lab(t, [], { web });
  const source = { kind: 'git', url: `https://${at}`, commit: nameOf(top) };
  const id = said(
    await d.phone.change('POST', '/imports', { kind: 'extension', input: { source } }),
    'importId',
  );
  for (let n = 1; n <= 4; n++) {
    await until('it is asked', () => web.hits(refs) >= n);
    await d.stop();
    if (n === 4) serveMade(web, at, { pack: () => packOf([top, root, file]) });
    d = await wholeDaemon(t, [], { root: d.root, swap: onOneDisk, web });
    assert.equal(await d.host.need('extensions'), 'ready', d.lines.slice(-8).join(''));
  }
  const { state, report } = await ended(d, id);
  assert.equal(state, 'ready', JSON.stringify(report));
});

test('import.crash: a kill right after the signature is one installation', async (t) => {
  const { d } = await lab(t);
  const { report } = await readImport(d, { kind: 'archive', blob: await upload(d, ARCHIVE) });
  const [asked] = await waiting(d);
  assert.ok(asked !== undefined && asked.id === report.proposalId);
  const body: JsonObject = {
    ...{ clientOpId: randomUUID(), decision: 'accept' },
    authority: d.phone.own({
      ...{ kind: 'proposal', proposalId: asked.id, confirmReplace: false },
      diffDigest: sha256Hex(asked.diff),
    }) as unknown as JsonObject,
  };
  const sign = (): Promise<JsonObject> => d.phone.call('POST', `/proposals/${asked.id}/resolve`, body);
  d.phone.drop();
  const first = await d.asProcess({ XINU_FAULT: 'after_accept_commit:1' });
  await sign().catch(() => undefined);
  assert.deepEqual(await first.ended, { code: null, signal: 'SIGKILL' });
  d.phone.drop();
  const second = await d.asProcess();
  await sign();
  assert.deepEqual(
    (await shown(d)).map((p) => [p.state, p.digest]),
    [['installed', report.digest]],
  );
  assert.deepEqual(await waiting(d), []);
  await second.helper.call('daemon.shutdown', {});
  await second.ended;
  assert.deepEqual([notices(d), copies(d)], [[], [`garden-helper/${report.digest}`]]);
  assert.equal(d.rows("SELECT 1 FROM audit_log WHERE kind = 'extension'").length, 1);
});
