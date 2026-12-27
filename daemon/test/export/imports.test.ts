import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import type { JsonObject } from '@xinu/proto';
import { sha256Hex } from '@xinu/proto/signing';
import { dayInWords } from '../../src/backup/whereabouts.ts';
import { ownerZone } from '../../src/engine/zone.ts';
import { openExport } from '../../src/export/open.ts';
import { exportsWith } from '../../src/export/rows.ts';
import { idMaker } from '../../src/ids.ts';
import { type Files, everythingIn, filesIn, newExportKey } from '../support/export-lab.ts';
import { importStart } from '../support/import-lab.ts';
import { DAY } from '../support/jobs-lab.ts';
import { until } from '../support/model-lab.ts';
import { askExport, fetchExport, madeExport } from '../support/phone-export.ts';
import { insert } from '../support/seed-rows.ts';
import type { WholeDaemon } from '../support/whole-daemon.ts';

async function save(d: WholeDaemon, space: string): Promise<{ files: Files; at: number }> {
  const key = await newExportKey();
  const id = await askExport(d.phone, space, key.recipient);
  const ready = await madeExport(d.phone, id);
  assert.equal(ready.state, 'ready', ready.why);
  const file = join(dirname(d.root), `${id}.tar.age`);
  const folder = join(dirname(d.root), id);
  assert.ok(await fetchExport(d.phone, id, file));
  await d.phone.change('POST', `/exports/${id}/saved`, { sha256: sha256Hex(readFileSync(file)) });
  const { at } = await openExport({ file, folder, key: key.text, mark: () => Promise.resolve() });
  return { files: filesIn(folder), at };
}

async function purge(d: WholeDaemon, ref: string, at: number): Promise<void> {
  const refs = [ref];
  assert.deepEqual(
    d.store.readTx((r) => exportsWith(r, refs)),
    [at],
  );
  const authority = d.phone.own({ kind: 'purge', refs }) as unknown as JsonObject;
  await d.phone.change('POST', '/memory/purge', { refs, authority });
  const notices = () =>
    d.rows("SELECT body ->> '$.text' AS text FROM cards WHERE body ->> '$.code' = 'purge_done'");
  await until('the purge notice', () => notices().length > 0);
  const day = dayInWords(at, d.store.readTx(ownerZone));
  assert.deepEqual(String(notices()[0]?.['text']).match(/An export of [^.]+\./g), [
    `An export of ${day} may still have this.`,
  ]);
}

test('export.every_fact: imported owner facts stay in Work even when edited on acceptance', async (t) => {
  const x = await importStart(t);
  const { d } = x;
  await d.thread();
  const { id } = await x.bring({ space: 'work', text: 'Role: Harbour keeper\nEmployer: Old mill' });
  const { known } = await x.list(id);
  const role = known.find((k) => k.text.includes('Harbour keeper'));
  const employer = known.find((k) => k.text.includes('Old mill'));
  assert.ok(role && employer);
  await x.accept(role.proposalId, { scope: 'owner' });
  await x.accept(employer.proposalId, { scope: 'owner', editedText: 'New mill' });
  const [fact] = d.rows(
    "SELECT id FROM facts WHERE scope = 'owner' AND space IS NULL AND source_msg = ?",
    role.proposalId,
  );
  const ref = fact?.['id'];
  assert.ok(typeof ref === 'string');

  const work = await save(d, 'work');
  const { facts } = JSON.parse(work.files.get('data.json') ?? '{}') as { facts: { value: string }[] };
  assert.deepEqual(facts.map((f) => f.value).toSorted(), ['Harbour keeper', 'New mill']);
  // Separate days so a warning for the wrong archive cannot pass.
  d.setClock(2 * DAY);
  const personal = await save(d, 'personal');
  assert.doesNotMatch(everythingIn(personal.files), /Harbour keeper|New mill/);
  await purge(d, ref, work.at);
  assert.equal(x.count('SELECT count(*) FROM facts WHERE id = ?', ref), 0);
});

test('export.purge: a message imported between online copy steps is in the saved file and its warning', async (t) => {
  const x = await importStart(t);
  const { d } = x;
  await d.thread();
  const id = idMaker(d.host.clock)('och');
  const text = 'The lanterns are in the boathouse.';
  const before = d.host.clock.now();
  insert(d.store, 'imports', [
    { id: 'imp_harbour', kind: 'folder', state: 'ready', report: '{}', created_at: before },
  ]);
  // More than one 256-page step. Write through the same connection while SQLite is copying.
  insert(d.store, 'meta', [{ key: 'padding', value: 'x'.repeat(2 * 1024 * 1024), created_at: before }]);
  const copy = d.store.snapshotInto.bind(d.store);
  let steps = 0;
  t.mock.method(d.store, 'snapshotInto', (path: string, goOn?: () => boolean) => {
    if (dirname(dirname(path)) !== join(d.root, 'exports')) return copy(path, goOn);
    return copy(path, () => {
      if (++steps === 1) {
        d.setClock(1000);
        insert(d.store, 'imported_chats', [
          {
            ...{ id, chat: 'harbour', position: 0, space: 'work', import_id: 'imp_harbour' },
            ...{ speaker: 'owner', text, said_at: before - DAY, created_at: d.host.clock.now() },
          },
        ]);
      }
      return goOn?.() ?? true;
    });
  });
  const work = await save(d, 'work');
  assert.ok(steps > 1);
  assert.ok(work.files.get('data.json')?.includes(text));
  await purge(d, id, work.at);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text <> ''"), 0);
});
