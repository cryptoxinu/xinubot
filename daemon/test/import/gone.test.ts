import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import type { ImportAnswer, JsonObject } from '@xinu/proto';
import {
  type ImportLab,
  breaksAt,
  bringAgain,
  conflict,
  ended,
  hasArchive,
  importStart,
  linesOf,
  midway,
  purge,
  talkOf,
} from '../support/import-lab.ts';
import { CHAT_KEY, oldFolder, oldZip } from '../support/old-assistant.ts';
import { tempRoot } from '../support/temp-store.ts';

const LOG = 'sessions/2026-06-01.jsonl';
/** So many that they take a good while, and are written in thirty steps. */
const MANY = 12_000;

/** So many messages, with a key in one that is written with the second step. */
const WITH_KEY = talkOf(900).replace('Line 600 of', `Line 600 with ${CHAT_KEY} of`);
/**
 * The vault takes the key only when this is through, so the import stands still for as long: its first messages are
 * written and the others are not. It is given the import and the conversation.
 */
function atTheKey(
  t: TestContext,
  x: ImportLab,
  what: (by: string, chat: string) => Promise<void>,
): Promise<void> {
  const vault = x.d.host.port('fileWords');
  const take = vault.take.bind(vault);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  let hasBegun = false;
  t.mock.method(vault, 'take', async (...all: Parameters<typeof take>) => {
    if (!hasBegun) {
      hasBegun = true;
      await Promise.try(async () => {
        assert.equal(linesOf(x), 400);
        const [row] = x.d.rows('SELECT DISTINCT import_id, chat FROM imported_chats');
        await what(String(row?.['import_id']), `och:${String(row?.['chat'])}`);
      }).then(resolve, reject);
    }
    return await take(...all);
  });
  return promise;
}
/** The import that keeps the conversations of this folder now. */
async function begun(x: ImportLab, input: JsonObject): Promise<{ id: string; list: string }> {
  const { id: list } = await x.bring(input);
  const { importId } = await x.d.phone.change('POST', `/imports/${list}/keep`, {
    ...{ proposalIds: [], conversations: true },
  });
  return { id: importId as string, list };
}

test('chats.gone: a stop ends an import within one long conversation, and says in which file and how far', async (t) => {
  const x = await importStart(t);
  let id = '';
  const stop = midway(t, x, () => x.d.phone.change('POST', `/imports/${id}/stop`));
  ({ id } = await begun(x, { root: oldFolder(t, { [LOG]: talkOf(MANY) }) }));
  const { state, report } = await ended(x.d, id);
  await stop;
  assert.deepEqual([state, report.partial], ['ready', true], 'it says that all of it is here');
  const here = linesOf(x);
  assert.ok(here > 0 && here < MANY, `${here} messages`);
  const [item] = report.items;
  assert.deepEqual([item?.source, item?.reason], [LOG, 'not_reached']);
  assert.ok(item?.notes.includes(`${here} of its ${MANY} messages are here`), item?.notes.join());
});

test('chats.gone: an import that is purged within one long conversation brings nothing more, also not with the next one', async (t) => {
  const root = tempRoot(t);
  const x = await importStart(t, { root, isNew: true });
  const files = { [LOG]: WITH_KEY };
  const archive = await x.upload(oldZip(files));
  const gone = atTheKey(t, x, (by) => purge(x, by));
  const { list } = await begun(x, { archive });
  await gone;
  // Until nobody writes any more.
  await x.d.host.port('importers').close();
  assert.equal(linesOf(x), 0, 'it went on after the purge');
  assert.equal((await x.list(list)).conversations, undefined, 'the list offers them once more');
  await assert.rejects(x.keepChats(list), conflict('conversations_removed'));
  assert.deepEqual(hasArchive(x, archive), [0, false]);
  assert.equal(x.count('SELECT count(*) FROM imports WHERE source_blob IS NOT NULL'), 0);
  await x.d.stop();

  const y = await importStart(t, { root });
  await bringAgain(y, { root: oldFolder(t, files) });
  assert.equal(linesOf(y), 0, 'the next import has brought it back');
  await y.d.stop();
});

test('chats.gone: a conversation that is purged while it is written stays away, and the others of its import come', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [LOG]: WITH_KEY, 'sessions/2026-05-01.jsonl': talkOf(5, 'the yard') });
  const gone = atTheKey(t, x, (_, chat) => purge(x, chat));
  const by = await ended(x.d, (await begun(x, { root })).id);
  await gone;
  assert.equal(by.state, 'ready');
  assert.equal(linesOf(x), 0, 'it went on after the purge');
  assert.equal(linesOf(x, 'the yard'), 5);
  await bringAgain(x, { root });
  assert.equal(linesOf(x), 0, 'the next import has brought it back');
});

test('chats.gone: a purge of the tap that brought the rest keeps the rest away, and what is said later still comes', async (t) => {
  const x = await importStart(t);
  const root = oldFolder(t, { [LOG]: talkOf(500) });
  const { id } = await x.bring({ root });
  breaksAt(t, x, 400);
  await x.keepChats(id);
  assert.equal(linesOf(x), 400);
  const rest = await x.keepChats(id);
  assert.equal(linesOf(x), 500);
  await purge(x, rest.id);
  assert.equal(linesOf(x), 400);
  await bringAgain(x, { root });
  assert.equal(linesOf(x), 400, 'the next import has brought back what was purged');
  // The old assistant was used once more since.
  writeFileSync(join(root, LOG), talkOf(520));
  await bringAgain(x, { root });
  assert.equal(linesOf(x), 420);
  assert.equal(x.count("SELECT count(*) FROM imported_chats WHERE text LIKE 'Line 45_ of the log.'"), 0);
});

test('chats.gone: a purge that also names a conversation by something that is no key goes through', async (t) => {
  const x = await importStart(t);
  const { id } = await x.bring({ root: oldFolder(t, { [LOG]: talkOf(3) }) });
  const by = await x.keepChats(id);
  await purge(x, by.id, 'och:none');
  assert.equal(linesOf(x), 0);
});

test('chats.gone: a stop that was answered holds, also when the program is killed right after its commit', async (t) => {
  const x = await importStart(t);
  const main = join(import.meta.dirname, 'child.ts');
  // To hand the folder over is the first thing that it accepts, and the stop is the second.
  const doomed = await x.d.asProcess({ XINU_FAULT: 'after_accept_commit:2' }, main);
  const count = 1_500;
  const notes = Array.from({ length: count }, (_, n) => [`memory/berth-${n}.md`, `Berth ${n} is free.\n`]);
  const root = oldFolder(t, Object.fromEntries(notes) as Record<string, string>);
  const { importId } = await x.d.phone.change('POST', '/imports', {
    ...{ kind: 'folder', input: { root, space: 'work' } },
  });
  await x.d.phone.change('POST', `/imports/${importId as string}/stop`).catch(() => undefined);
  assert.equal((await doomed.ended).signal, 'SIGKILL');

  const again = await x.d.asProcess({}, main);
  // The database is the program's own, so the phone asks for the end of it.
  const now = async (): Promise<ImportAnswer> =>
    (await x.d.phone.call('GET', `/imports/${importId as string}`)) as unknown as ImportAnswer;
  let last = await now();
  for (let looks = 0; last.state === 'reading' && looks < 600; looks++) {
    await setTimeout(100);
    last = await now();
  }
  const report = last.report as unknown as { partial: boolean; totals: { proposed: number } };
  assert.equal(last.state, 'ready');
  assert.equal(report.partial, true, 'the stop was forgotten');
  assert.ok(report.totals.proposed < count, `${report.totals.proposed} notes`);
  again.child.kill('SIGTERM');
  await again.ended;
});
