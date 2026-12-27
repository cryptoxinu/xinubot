import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { cleanCopy } from '../../src/backup/snapshot.ts';
import { makeExport } from '../../src/export/make.ts';
import { worksOf } from '../../src/export/notes.ts';
import { openExport } from '../../src/export/open.ts';
import { OLD_CHAT } from '../../src/memory/old-chats.ts';
import { matchOf, putTombstone } from '../../src/memory/tombstones.ts';
import {
  everythingIn,
  exportLab,
  filesIn,
  labelled,
  leftOutOf,
  newExportKey,
} from '../support/export-lab.ts';
import { memoryStart } from '../support/memory-start.ts';
import { insert } from '../support/seed-rows.ts';
import { DEVICE } from '../support/temp-store.ts';

test('export.contents: earlier conversations stay apart, in order and in their own space', async (t) => {
  const lab = await exportLab(t);
  const at = Date.UTC(2024, 5, 2, 12);
  const work = 'imp_work';
  const gone = 'imp_gone';
  const add = (
    chat: string,
    position: number,
    text: string,
    saidAt: number | null = null,
    importId = work,
    space = 'work',
  ): string => {
    const id = lab.newId('och');
    insert(lab.store, 'imported_chats', [
      {
        ...{ id, chat, position, text, space, import_id: importId, created_at: lab.clock.now() },
        ...{ speaker: position === 0 ? 'owner' : 'assistant', said_at: saidAt },
      },
    ]);
    return id;
  };
  add('OUT-key', 2, 'W-reply', at);
  add('OUT-key', 0, 'W-ask <script>');
  const message = add('OUT-key', 1, 'OUT-message');
  add('OUT-key', 3, '');
  add('OUT-key', 4, 'OUT-repeat by the blue mill');
  add('OUT-chat', 0, 'OUT-conversation');
  add('OUT-import', 0, 'OUT-whole', null, gone);
  add('OUT-home', 0, 'P-ask', null, 'imp_home', 'personal');
  lab.forget(message, gone, lab.fact({ space: 'work', value: 'the blue mill' }));
  // A purge can already be recorded while the rows still wait to be removed.
  lab.store.tx((tx) =>
    putTombstone(tx, {
      ...{ id: lab.newId('tmb'), kind: 'message', match: matchOf(tx, [`${OLD_CHAT}OUT-chat`]) },
      ...{ mode: 'purge', reason: 'asked', at: lab.clock.now() },
    }),
  );
  await lab.say(lab.chat('work', 'Now'), 'In this app');
  for (const space of ['work', 'personal']) {
    const { files, made } = await lab.export(space);
    const data = JSON.parse(files.get('data.json') ?? '{}') as {
      chats: unknown[];
      earlierChats: { page: string; messages: unknown[] }[];
      facts: unknown[];
    };
    const isWork = space === 'work';
    assert.equal(data.chats.length, isWork ? 1 : 0);
    assert.deepEqual(data.facts, []);
    assert.equal(data.earlierChats.length, 1);
    const [chat] = data.earlierChats;
    assert.ok(chat);
    assert.deepEqual(
      chat.messages,
      isWork
        ? [
            { who: 'owner', at: null, text: 'W-ask <script>' },
            { who: 'assistant', at, text: 'W-reply' },
          ]
        : [{ who: 'owner', at: null, text: 'P-ask' }],
    );
    assert.deepEqual([made.counts.threads, made.counts.messages], isWork ? [2, 3] : [1, 1]);
    const all = everythingIn(files);
    assert.doesNotMatch(all, /OUT-|the blue mill|imp_work|imp_home|imp_gone/);
    assert.doesNotMatch(all, isWork ? /P-ask/ : /W-ask|W-reply|In this app/);
    const start = files.get('Start Here.html') ?? '';
    assert.match(start, /Chats with your earlier assistant/);
    assert.ok(start.includes(encodeURI(chat.page)));
    const page = files.get(chat.page) ?? '';
    assert.match(page, /You, date unknown/);
    assert.doesNotMatch(page, /1970|undefined/);
    if (isWork) {
      assert.match(page, /W-ask &lt;script&gt;[\s\S]*Earlier assistant, .*2024[\s\S]*W-reply/);
      assert.doesNotMatch(page, /<script>/);
      assert.equal(leftOutOf(files).find((l) => l.what === 'forgotten')?.n, 6);
    } else assert.match(page, /P-ask/);
  }
});

test('export.every_fact: accepting a Work proposal for the owner keeps its source, even after an edit', async (t) => {
  const x = await memoryStart(t);
  const threadId = x.chat({ space: 'work' });
  for (const [predicate, value, edit] of [
    ['role', 'Mill keeper', {}],
    ['works_at', 'Old harbour', { editedText: 'New harbour' }],
  ] as const) {
    const key = { scope: 'space:work', space: 'work', subject: 'owner', predicate };
    const id = x.propose({
      ...{ kind: 'fact', target: JSON.stringify(key), diff: value, source: { threadId } },
      ...{ origin: 'untrusted', tainted: true, spaces: ['work'] },
      change: {
        ...key,
        ...{ kind: 'fact', value, origin: 'untrusted', validFrom: x.clock.now(), source: 'msg_mail' },
        ...{ labels: { ...labelled('work'), untrusted: true }, knownTo: null, knownBy: 'rule' },
        ...{ sensitive: false, unsure: false },
      },
    });
    await x.route(
      'POST /proposals/{id}/resolve',
      { id },
      {
        ...{ decision: 'accept', clientOpId: id, scope: 'owner' },
        ...edit,
      },
    );
  }
  assert.deepEqual(
    x.rows().map((f) => [f.scope, f.origin]),
    [
      ['owner', 'untrusted'],
      ['owner', 'owner'],
    ],
  );
  const outside = dirname(x.dir.root);
  const database = join(outside, 'copy.db');
  await x.store.snapshotInto(database);
  cleanCopy(database);
  const works = x.store.readTx((r) => worksOf(r, x.port('homeRepo').view(r)));
  for (const space of ['work', 'personal']) {
    const key = await newExportKey();
    const to = join(outside, `${space}.tar.age`);
    const folder = join(outside, space);
    const made = await makeExport({
      ...{ database, root: x.dir.root, works, space, device: DEVICE },
      ...{ to, at: x.clock.now(), recipients: [key.recipient] },
    });
    await openExport({ file: to, folder, key: key.text, mark: () => Promise.resolve() });
    const files = filesIn(folder);
    const { facts } = JSON.parse(files.get('data.json') ?? '{}') as { facts: { value: string }[] };
    const expected = space === 'work' ? ['Mill keeper', 'New harbour'] : [];
    assert.deepEqual(facts.map((f) => f.value).toSorted(), expected);
    assert.equal(made.counts.facts, expected.length);
    for (const value of expected) assert.ok(files.get('What I Know.html')?.includes(value));
    if (space === 'personal') assert.doesNotMatch(everythingIn(files), /Mill keeper|New harbour/);
  }
});
