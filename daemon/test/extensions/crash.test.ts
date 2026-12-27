import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { zipOf } from '../support/old-assistant.ts';
import { TWO, copies, ended, lab, notices, readImport, said, shown, upload, waiting } from './support.ts';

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
