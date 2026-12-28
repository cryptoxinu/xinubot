import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countedIn } from '../../src/bots/import/chats/counted.ts';
import { handedIn, putInput } from '../../src/bots/import/handed.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import { bringAgain, ended, importStart, isKept, purge, talkOf } from '../support/import-lab.ts';
import { oldFolder } from '../support/old-assistant.ts';

test('chats.earlier: the second changed-key purge removes file 201 beyond the names in the report', async (t) => {
  const x = await importStart(t);
  const hidden = 'sessions/2026-01-01 Zorvelin.json';
  const timestamp = '2026-05-02T07:00:00Z';
  const question = 'When is the tide?';
  const both = JSON.stringify({
    conversations: ['Marinel', 'Pieron'].map((id, n) => ({
      id,
      messages: [
        { role: 'user', content: question, timestamp },
        { role: 'assistant', content: n === 0 ? 'Noon.' : 'Dusk.' },
      ],
    })),
  });
  const others = Array.from({ length: 200 }, (_, n) => `sessions/2026-02-01 berth ${n}.jsonl`);
  const root = oldFolder(t, {
    ...Object.fromEntries(others.map((path, n) => [path, talkOf(2, `berth ${n}`)])),
    [hidden]: both,
  });
  const { id, report } = await x.bring({ root });
  assert.equal(report.items[0]?.files, 201);
  assert.equal(report.items[0]?.notes[200], 'and 1 more');
  assert.doesNotMatch(JSON.stringify(report), /Zorvelin/);

  const blobs = x.d.host.port('blobs');
  const input = () => {
    const [row] = x.d.rows('SELECT source_blob FROM imports WHERE id = ?', id);
    const blob = String(row?.['source_blob']);
    const handed = handedIn(blobs, blob);
    assert.ok(handed);
    const files = countedIn(handed.more ?? {});
    assert.ok(files);
    return { blob, handed, files };
  };
  // Before 0176 the count had four fields, and the report had no membership for the group.
  const { blob, handed, files } = input();
  x.d.store.tx((tx) => {
    const keys = new Keys('', () => 0);
    const counted = Object.fromEntries(
      [...files].map(([path, { chats, beyond }]) => {
        const lines = chats.map(({ key, count, digest, name }) => {
          const opening = JSON.stringify([name, timestamp, 'owner', question]);
          const old = path === hidden ? keys.of(tx, path, opening, 'chat:work') : key;
          return [old, count, digest, name];
        });
        return [path, { chats: lines, beyond }];
      }),
    );
    const old = putInput(tx, blobs, { ...handed, more: { counted } });
    tx.prepare(
      `UPDATE imports SET source_blob = ?, known_by = NULL,
         report = json_remove(report, '$.card', '$.items[0].of') WHERE id = ?`,
    ).run([old, id]);
    blobs.dropNow(tx, blob);
  });

  await bringAgain(x, { root: oldFolder(t, { 'sessions/main.json': both }) });
  const remove = async (answer: string) => {
    const [row] = x.d.rows('SELECT chat FROM imported_chats WHERE text = ?', answer);
    assert.ok(row);
    await purge(x, 'och:' + String(row['chat']));
  };
  await remove('Noon.');
  assert.deepEqual(
    input()
      .files.get(hidden)
      ?.chats.map((c) => c.name),
    ['', 'Pieron'],
  );
  await remove('Dusk.');
  const left = input().files;
  assert.equal(left.has(hidden), false);
  assert.deepEqual(new Set(left.keys()), new Set(others));
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  assert.deepEqual((await ended(x.d, id)).report.items[0]?.notes, report.items[0]?.notes);
});
