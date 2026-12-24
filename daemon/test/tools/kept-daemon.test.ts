import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { canonicalJson } from '@xinu/proto/signing';
import { sha256 } from '../../src/tools/files/hash.ts';
import { ownerRoot } from '../support/folders.ts';
import { until } from '../support/model-lab.ts';
import { ON_MAC } from '../support/sandbox-lab.ts';
import { type WholeDaemon, wholeDaemon } from '../support/whole-daemon.ts';

/** What the owner does in the app: names a folder and signs that bots may write in it. */
async function openFolder(d: WholeDaemon, path: string): Promise<void> {
  const item = { kind: 'folder', path, access: 'write', space: 'personal', label: 'Papers' };
  const said = await d.phone.change('POST', '/policy/pending', { items: [item] });
  const [row] = d.rows(
    "SELECT json_extract(source, '$.item.folderId') AS id FROM proposals WHERE id = ?",
    said['pendingId'] as string,
  );
  const key = d.phone.approve ?? assert.fail('this phone cannot approve');
  const body = canonicalJson({
    ...{ v: 1, kind: 'folder', folderId: String(row?.['id']), path, access: 'write', space: 'personal' },
    ...{ expiresAt: d.host.clock.now() + 60_000, deviceId: d.phone.id, nonce: d.phone.nonce() },
    epoch: Number(d.rows("SELECT value FROM meta WHERE key = 'epoch'")[0]?.['value'] ?? 0),
  });
  await d.phone.change('POST', '/policy/confirm', {
    authority: { body, keyId: key.keyId, signature: key.sign(body) },
  });
}

/** On a Mac alone: only there the daemon can find out that a disk is its own. */
test(
  'kept.daemon: the daemon that ships changes a document without a question, and Undo on the phone puts it back',
  ON_MAC,
  async (t) => {
    const folder = join(ownerRoot(t), 'papers');
    mkdirSync(folder);
    const path = join(folder, 'plan.md');
    writeFileSync(path, 'old\n');
    const args: JsonObject = {
      op: 'write',
      path,
      content: 'new\n',
      expectedSha256: sha256(Buffer.from('old\n')),
    };
    const d = await wholeDaemon(t, [
      { events: [{ tool_call: { name: 'files_write', args } }, { stop: 'tool_calls' }] },
      { events: [{ text: 'It is done.' }, { stop: 'end' }] },
    ]);
    assert.equal(await d.host.need('core-tools'), 'ready');
    await openFolder(d, folder);
    assert.equal(await d.ask(await d.thread(), 'Bring my plan up to date.'), 'succeeded');
    assert.equal(readFileSync(path, 'utf8'), 'new\n');
    const cards = (code: string) =>
      d.rows("SELECT id FROM cards WHERE kind = 'notice' AND json_extract(body, '$.code') = ?", code);
    assert.deepEqual(d.rows("SELECT id FROM cards WHERE kind = 'approval'"), []);

    const id = String(cards('files_changed')[0]?.['id']);
    await d.phone.change('POST', `/cards/${id}/answer`, { answer: { action: 'undo' } });
    await until('the file is put back', () => cards('files_put_back').length === 1);
    assert.equal(readFileSync(path, 'utf8'), 'old\n');
    d.script.check();
  },
);
