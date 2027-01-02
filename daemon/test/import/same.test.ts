import assert from 'node:assert/strict';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import type { ImportList } from '@xinu/proto';
import { shortOf } from '../../src/bots/import/chats/gone.ts';
import { Keys } from '../../src/bots/import/keys.ts';
import type { ImportReport, ReportItem } from '../../src/bots/import/types.ts';
import {
  type ImportLab,
  bringAgain,
  importStart,
  isKept,
  linesOf,
  midway,
  purge,
  talkOf,
} from '../support/import-lab.ts';
import { CHAT_KEY, oldFolder } from '../support/old-assistant.ts';

/*
 * Which conversation of a file is the one that is here already, and whether it still says the same up to there. And what
 * it was called, which goes with it.
 */

const EXPORT = 'conversations/export.json';
const OTHER = 'conversations/copy of the export.json';
const FOUR = ['Which rope is it?', 'The tarred one.', 'And the oar?', 'In the loft.'];
const NEW = ['Is it raining?', 'Not before noon.'];

interface Talk {
  /** What the file calls it. */
  id?: string;
  said: string[];
}
const messagesOf = (said: readonly string[]) =>
  said.map((text, n) => ({
    ...{ sender: n % 2 === 0 ? 'human' : 'assistant', text },
    created_at: `2026-04-03T08:${String(n).padStart(2, '0')}:00Z`,
  }));
const exported = (...all: Talk[]): string =>
  JSON.stringify({
    conversations: all.map(({ id, said }) => ({
      ...(id === undefined ? {} : { id }),
      messages: messagesOf(said),
    })),
  });
/** What is here of each conversation, in its order. */
const here = (x: ImportLab): string[][] => {
  const rows = x.d.rows('SELECT chat, text FROM imported_chats ORDER BY chat, position');
  return [...Map.groupBy(rows, (r) => String(r['chat'])).values()].map((all) =>
    all.map((r) => String(r['text'])),
  );
};
const itemOf = ({ items }: ImportReport, source: string): ReportItem =>
  items.find((i) => i.source === source) ?? assert.fail(`nobody names ${source}`);
const offered = async (x: ImportLab, id: string): Promise<ImportList['conversations']> =>
  (await x.list(id)).conversations;

/** One conversation is here, and the file has another state of it by now. */
async function changedTo(
  t: TestContext,
  was: string[],
  now: string[],
): Promise<{ x: ImportLab; root: string; put: (...all: Talk[]) => void }> {
  const x = await importStart(t);
  const root = oldFolder(t, { [EXPORT]: exported({ id: 'boat', said: was }) });
  await bringAgain(x, { root });
  assert.deepEqual(here(x), [was]);
  const put = (...all: Talk[]): void => {
    writeFileSync(join(root, EXPORT), exported(...all));
  };
  put({ id: 'boat', said: now });
  return { x, root, put };
}

// -- The same up to where it is here

const [A = '', B = '', C = '', D = ''] = FOUR;
const CHANGED: readonly [what: string, now: string[]][] = [
  ['with something new in its middle', [A, B, ...NEW, C, D]],
  ['with another answer in the place of one', [A, 'The one of hemp.', C, D, 'Thanks.']],
  ['with another last answer', [A, B, C, 'Under the bench.', 'Thanks.']],
];
for (const [what, now] of CHANGED)
  test(`chats.same: nothing is put behind a conversation that came back ${what}`, async (t) => {
    const { x, root, put } = await changedTo(t, FOUR, now);
    const { id, report } = await x.bring({ root });
    assert.equal(await offered(x, id), undefined, 'it is offered as if it had only gone on');
    assert.equal(itemOf(report, EXPORT).reason, 'changed');
    // Another one of the same file still comes, and the report of that says what stayed out.
    put({ id: 'boat', said: now }, { id: 'shed', said: ['Is the shed dry?', 'It is.'] });
    const next = await x.bring({ root });
    assert.equal((await offered(x, next.id))?.count, 1);
    const kept = (await x.keepChats(next.id)).report;
    assert.deepEqual(here(x).sort(), [FOUR, ['Is the shed dry?', 'It is.']].sort());
    assert.equal(kept.partial, true, 'nobody says that something stayed out');
    assert.match(
      itemOf(kept, EXPORT).notes.join(),
      /one conversation left out, not the same as what is here/,
    );
  });

test('chats.same: one that was changed without having become longer is named too', async (t) => {
  const { x, root } = await changedTo(t, FOUR, [A, 'The one of hemp.', C, D]);
  const { id, report } = await x.bring({ root });
  assert.equal(itemOf(report, EXPORT).reason, 'changed');
  assert.equal(await offered(x, id), undefined);
  assert.deepEqual(here(x), [FOUR]);
});

test('chats.same: one that has only gone on comes, also behind a key that was taken out and a message that was purged', async (t) => {
  const x = await importStart(t);
  const was = [A, `Take ${CHAT_KEY} for the gate.`, C, D];
  const root = oldFolder(t, { [EXPORT]: exported({ id: 'boat', said: was }) });
  await bringAgain(x, { root });
  const [row] = x.d.rows('SELECT id FROM imported_chats WHERE text = ?', C);
  await purge(x, String(row?.['id']));
  writeFileSync(join(root, EXPORT), exported({ id: 'boat', said: [...was, ...NEW] }));
  await bringAgain(x, { root });
  assert.deepEqual(
    here(x).map((all) => all.slice(-3)),
    [[D, ...NEW]],
  );
  // The same where nobody has written down how far it was read.
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_count = NULL, said_digest = NULL').run([]));
  writeFileSync(join(root, EXPORT), exported({ id: 'boat', said: [...was, ...NEW, 'Good.'] }));
  await bringAgain(x, { root });
  assert.deepEqual(
    here(x).map((all) => all.slice(-3)),
    [[...NEW, 'Good.']],
  );
  x.d.store.tx((tx) => tx.prepare('UPDATE import_items SET said_count = NULL, said_digest = NULL').run([]));
  writeFileSync(join(root, EXPORT), exported({ id: 'boat', said: [...was, 'Is it?', ...NEW, 'Good.'] }));
  const { report } = await x.bring({ root });
  assert.equal(itemOf(report, EXPORT).reason, 'changed');
});

test('chats.same: nothing more of a conversation is written once another import has written something else there', async (t) => {
  const x = await importStart(t);
  const file = 'sessions/2026-06-01.jsonl';
  const { id } = await x.bring({ root: oldFolder(t, { [file]: talkOf(900) }) });
  const done = midway(t, x, () => {
    x.d.store.tx((tx) =>
      tx.prepare("UPDATE import_items SET said_count = 3, said_digest = 'another'").run([]),
    );
    return Promise.resolve();
  });
  const { report } = await x.keepChats(id);
  await done;
  assert.equal(linesOf(x), 400);
  assert.equal(report.partial, true);
  assert.equal(itemOf(report, file).reason, 'changed');
});

// -- The same one in another file

test('chats.same: a conversation with an id is one, whatever file it stands in, and one that was purged stays away', async (t) => {
  const x = await importStart(t);
  const file = (...said: string[]): string => exported({ id: 'boat', said });
  const root = oldFolder(t, { [EXPORT]: file(...FOUR) });
  await bringAgain(x, { root });
  renameSync(join(root, EXPORT), join(root, OTHER));
  const same = await x.bring({ root });
  assert.equal(await offered(x, same.id), undefined, 'it is offered once more');
  writeFileSync(join(root, OTHER), file(...FOUR, ...NEW));
  await bringAgain(x, { root });
  assert.deepEqual(here(x), [[...FOUR, ...NEW]]);

  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  await purge(x, `och:${String(row?.['chat'])}`);
  for (const path of [EXPORT, OTHER, 'conversations/of-2026-05-02.json']) {
    const { id, report } = await x.bring({ root: oldFolder(t, { [path]: file(...FOUR, ...NEW) }) });
    assert.equal(await offered(x, id), undefined, `${path} brings it back`);
    assert.equal(itemOf(report, path).reason, 'forgotten');
  }
  assert.deepEqual(here(x), []);
});

test('chats.same: in two files of a folder it is one, and without an id each file has its own', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, {
    [EXPORT]: exported({ id: 'boat', said: FOUR }),
    [OTHER]: exported({ id: 'boat', said: [...FOUR, ...NEW] }),
  });
  const { id } = await x.bring({ root });
  assert.equal((await offered(x, id))?.count, 1);
  await x.keepChats(id);
  assert.deepEqual(here(x), [[...FOUR, ...NEW]]);
  const none = oldFolder(t, { [EXPORT]: exported({ said: FOUR }), [OTHER]: exported({ said: FOUR }) });
  const { id: next } = await x.bring({ root: none });
  assert.equal((await offered(x, next))?.count, 2);
});

/** The key that a conversation with an id had until its file was no part of it any more. */
function olderKey(x: ImportLab, said: readonly string[]): string {
  const [first] = messagesOf(said);
  const begins = JSON.stringify(['boat', first?.created_at, 'owner', first?.text]);
  return x.d.store.readTx((r) => new Keys('', () => 0).of(r, EXPORT, begins, 'chat:work'));
}
test('chats.same: what was kept or purged under a key of the older form is known by it', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [EXPORT]: exported({ id: 'boat', said: FOUR }) });
  await bringAgain(x, { root });
  const older = olderKey(x, FOUR);
  x.d.store.tx((tx) => {
    tx.prepare('UPDATE imported_chats SET chat = ?').run([older]);
    tx.prepare('UPDATE import_items SET key = ?').run([older]);
  });
  writeFileSync(join(root, EXPORT), exported({ id: 'boat', said: [...FOUR, ...NEW] }));
  await bringAgain(x, { root });
  assert.deepEqual(here(x), [[...FOUR, ...NEW]]);
  assert.equal(x.d.rows('SELECT DISTINCT chat FROM imported_chats')[0]?.['chat'], older);

  await purge(x, `och:${older}`);
  assert.equal(x.count('SELECT count(*) FROM imported_chats_gone WHERE chat = ?', shortOf(older)), 1);
  // As over an older database, which has the mark from the ledger alone.
  x.d.store.tx((tx) => tx.prepare('DELETE FROM import_items').run([]));
  const { id, report } = await x.bring({ root });
  assert.equal(await offered(x, id), undefined);
  assert.equal(itemOf(report, EXPORT).reason, 'forgotten');
});

// -- What it was called

const NAME = 'Zorvelin and the harbour master';
test('chats.names: what a conversation was called goes with it, from the report and from what was handed over', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [EXPORT]: exported({ id: NAME, said: FOUR }) });
  const { id } = await x.bring({ root });
  assert.deepEqual(isKept(x, NAME).length > 0, true, 'the first look counts it by its name');
  writeFileSync(join(root, EXPORT), exported({ id: NAME, said: [...FOUR, ...NEW] }));
  const { report } = await x.keepChats(id);
  assert.match(itemOf(report, EXPORT).notes.join(), /more has come in one conversation.*Zorvelin/);
  // One that nobody has kept yet, but that a later list has counted.
  await x.bring({ root });
  const [row] = x.d.rows('SELECT DISTINCT chat FROM imported_chats');
  await purge(x, `och:${String(row?.['chat'])}`);
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  const again = await x.bring({ root });
  assert.equal(itemOf(again.report, EXPORT).reason, 'forgotten');
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
});

test('chats.names: the same when it is purged while the others of its file still come', async (t) => {
  const x = await importStart(t);
  const long = Array.from({ length: 900 }, (_, n) => `Line ${n} of the log.`);
  const all = (more: string[]): string =>
    exported({ id: NAME, said: [...long, ...more] }, { id: 'boat', said: FOUR });
  const root = oldFolder(t, { [EXPORT]: all([]) });
  const { id } = await x.bring({ root });
  writeFileSync(join(root, EXPORT), all(NEW));
  const purged = midway(t, x, (chat) => purge(x, chat));
  await x.keepChats(id);
  await purged;
  assert.deepEqual(isKept(x, 'Zorvelin'), []);
  assert.equal(linesOf(x), 0);
});

test('chats.names: a key in the place of a name is in no report and no file, whole or in part', async (t) => {
  const x = await importStart(t);
  // Where the name is cut off, a half of the key would be left.
  const names = [CHAT_KEY, `The mooring list and the gate of the yard: ${CHAT_KEY}`];
  const all = (more: string[]): string =>
    exported(...names.map((n) => ({ id: n, said: [...FOUR, ...more] })));
  const root = oldFolder(t, { [EXPORT]: all([]) });
  const { id } = await x.bring({ root });
  assert.deepEqual(isKept(x, CHAT_KEY.slice(0, 14)), []);
  writeFileSync(join(root, EXPORT), all(NEW));
  const { report } = await x.keepChats(id);
  assert.match(itemOf(report, EXPORT).notes.join(), /The mooring list/);
  assert.deepEqual(isKept(x, CHAT_KEY.slice(0, 14)), []);
});

test('chats.same: an untimed id kept before days were distinguished still honours a purge', async (t) => {
  const x = await importStart(t);
  const path = 'sessions/2026-04-01.jsonl';
  const entry = JSON.stringify({ sessionId: 'main', role: 'user', content: A });
  const root = oldFolder(t, { [path]: entry });
  await bringAgain(x, { root });
  assert.deepEqual(here(x), [[A]]);
  const begins = JSON.stringify(['main', null, 'owner', A]);
  const old = x.d.store.readTx((r) => new Keys('', () => 0).of(r, '', begins, 'chat:work'));
  x.d.store.tx((tx) => {
    tx.prepare('UPDATE imported_chats SET chat = ?').run([old]);
    tx.prepare('UPDATE import_items SET key = ?').run([old]);
  });
  await purge(x, 'och:' + old);
  const next = await x.bring({ root });
  assert.equal(await offered(x, next.id), undefined);
  assert.equal(next.report.bySkip.forgotten, 1);
});
