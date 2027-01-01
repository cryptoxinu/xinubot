import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import type { JsonObject, MessageBlock } from '@xinu/proto';
import { findModule } from '../../src/find/module.ts';
import { purgeOwn } from '../../src/store/purge.ts';
import { botCards } from '../../src/tools/bot-cards.ts';
import type { ToolContext, ToolResult } from '../../src/tools/types.ts';
import { type MemoryTest, memoryStart } from '../support/memory-start.ts';
import { DEVICE, NO_LABELS } from '../support/temp-store.ts';

const run = (x: MemoryTest, threadId: string): string =>
  x.store.readTx((r) =>
    String(r.prepare('SELECT id FROM runs WHERE thread_id = ? ORDER BY id DESC').get([threadId])?.['id']),
  );
type Answer = ToolResult & {
  value: { found: boolean; candidates?: JsonObject[]; looked: JsonObject[] };
};
/** The bot looks for a file in the last run of a chat. */
async function finds(x: MemoryTest, threadId: string, query: JsonObject): Promise<Answer> {
  const tool = x
    .port('toolRegistry')
    .all()
    .find((t) => t.name === 'find_file');
  assert.ok(tool);
  const runId = run(x, threadId);
  const { bot, space } = x.port('spaceContext').of(runId);
  const ctx = {
    runId,
    threadId,
    bot,
    space,
    attended: true,
    clock: x.clock,
    signal: new AbortController().signal,
    cards: botCards({ runId, threadId, labels: () => NO_LABELS, commit: (fn) => x.tx(fn) }),
  };
  const out = await tool.run('search', { query }, ctx as unknown as ToolContext);
  const [first] = out.content;
  return { ...out, value: JSON.parse(first?.type === 'text' ? first.text : '{}') as Answer['value'] };
}
const names = (a: Answer): unknown[] => (a.value.candidates ?? []).map((c) => c['name']);

async function lab(t: TestContext) {
  const x = await memoryStart(t, { modules: [findModule()] });
  assert.equal(await x.h.need('find'), 'ready');
  /** The owner sends a file into a chat. */
  const sends = async (thread: string, name: string, bytes = name, mediaType = 'application/pdf') => {
    const about = { mediaType, origin: 'owner', labels: { ...NO_LABELS, untrusted: true } } as const;
    const { sha256: blob } = x.tx((tx) => x.port('blobs').putIn(tx, Buffer.from(bytes), about));
    const file = { type: 'attachment', blob, name, mediaType, size: bytes.length, inputKind: 'attached' };
    await x.tell(thread, [{ type: 'text', text: 'Keep it.', inputKind: 'typed' }, file as MessageBlock]);
    return blob;
  };
  return { x, sends };
}

test('find.scope: a chat private to a device, the other space and another bot are not looked in, whoever has the same bytes', async (t) => {
  const { x, sends } = await lab(t);
  x.bot('ada', ['work']);
  const own = x.chat();
  await sends(own, 'Lease own.pdf');
  await sends(x.chat({ privateTo: DEVICE }), 'Lease private.pdf');
  await sends(x.chat({ space: 'personal' }), 'Lease home.pdf');
  await sends(x.chat({ bot: 'ada' }), 'Lease of ada.pdf');
  // The same bytes stand in each of them, under names of their own.
  await sends(own, 'Tenancy.pdf', 'the same');
  await sends(x.chat({ space: 'personal' }), 'Lease tenancy.pdf', 'the same');

  const here = x.chat();
  await x.tell(here, 'Where is my lease?');
  const got = await finds(x, here, { words: ['lease'] });
  assert.deepEqual(names(got), ['Lease own.pdf']);
  assert.equal(got.origin, 'untrusted');
  assert.deepEqual(
    [got.labels?.untrusted, got.labels?.private, got.labels?.spaces, got.labels?.privateSources],
    [true, true, ['work'], ['memory:work']],
  );
  const [first] = got.value.candidates ?? [];
  assert.deepEqual(
    [first?.['place'], first?.['kind'], first?.['why']],
    ['Your chats, A thread', 'pdf', ['name']],
  );
  assert.equal(JSON.stringify(got).includes('home'), false);
  assert.deepEqual(got.value.looked, [
    { place: 'Your chats', state: 'searched', found: 1 },
    { place: 'Your space Personal', state: 'other_space' },
  ]);

  // In the private chat itself its own file is there.
  const secret = x.chat({ privateTo: DEVICE });
  await sends(secret, 'Lease secret.pdf');
  assert.deepEqual(names(await finds(x, secret, { words: ['lease', 'secret'] })), ['Lease secret.pdf']);
});

test('find.scope: a run that another bot asked for finds nothing of the chats', async (t) => {
  const { x, sends } = await lab(t);
  x.bot('ada', ['work']);
  await sends(x.chat(), 'Lease own.pdf');
  const [mine, theirs, asked] = [x.chat(), x.chat({ bot: 'ada' }), x.chat()];
  for (const chat of [mine, asked]) await x.tell(chat, 'Look.');
  await x.tell(theirs, 'Ask.');
  assert.deepEqual(names(await finds(x, mine, { words: ['lease'] })), ['Lease own.pdf']);
  x.tx((tx) => tx.prepare('UPDATE runs SET parent_id = ? WHERE id = ?').run([run(x, theirs), run(x, asked)]));
  const got = await finds(x, asked, { words: ['lease'] });
  assert.equal(got.value.found, false);
  assert.deepEqual([got.origin, got.labels?.untrusted], ['system', false]);
});

test('find.scope: a message that was forgotten takes its file out of every search', async (t) => {
  const { x, sends } = await lab(t);
  const chat = x.chat();
  await sends(chat, 'Lease own.pdf');
  await x.tell(chat, 'Look.');
  assert.equal((await finds(x, chat, { words: ['lease'] })).value.found, true);
  x.tx((tx) => {
    const all = tx.prepare('SELECT id FROM messages WHERE thread_id = ?').all([chat]);
    purgeOwn(
      tx,
      'messages',
      all.map((m) => String(m['id'])),
      'tmb_x',
    );
  });
  assert.equal((await finds(x, chat, { words: ['lease'] })).value.found, false);
});

test('find.named: a file that came with words for another model is not even named, and all others are', async (t) => {
  const { x } = await lab(t);
  const here = x.chat();
  await x.tell(here, 'Where is my lease?');
  /** No model has answered these words. `isNamed`: the run has written down that they were for one alone. */
  const left = (name: string, words: string, state: 'waits' | 'failed', isNamed: boolean): string => {
    const threadId = x.chat();
    x.tx((tx) => {
      const mediaType = 'application/pdf';
      const about = { mediaType, origin: 'owner', labels: { ...NO_LABELS, untrusted: true } } as const;
      const { sha256: blob } = x.port('blobs').putIn(tx, Buffer.from(name), about);
      const file = { type: 'attachment', blob, name, mediaType, size: name.length, inputKind: 'attached' };
      const { messageId, runId } = tx.acceptOwnerMessage({
        ...{ deviceId: DEVICE, clientOpId: `left_${name.replaceAll(/\W/g, '_')}`, threadId },
        blocks: [{ type: 'text', text: words, inputKind: 'typed' }, file as MessageBlock],
      });
      if (state === 'waits') return;
      tx.prepare('UPDATE messages SET run_id = ? WHERE id = ?').run([runId, messageId]);
      const named = JSON.stringify(isNamed ? [messageId] : []);
      tx.prepare("UPDATE runs SET state = 'failed', named = ? WHERE id = ?").run([named, runId]);
    });
    return threadId;
  };
  const FOR_ONE = 'Use opus for this.';
  left('Lease waiting.pdf', FOR_ONE, 'waits', false);
  const its = left('Lease unanswered.pdf', FOR_ONE, 'failed', true);
  left('Lease to keep.pdf', 'Keep it.', 'waits', false);
  left('Lease that broke.pdf', 'Keep it.', 'failed', false);

  const told = async (chat: string): Promise<string[]> => {
    const all = JSON.stringify((await finds(x, chat, { words: ['lease'] })).value);
    return ['waiting', 'unanswered', 'to keep', 'that broke'].filter((n) => all.includes(`Lease ${n}.pdf`));
  };
  assert.deepEqual(await told(here), ['to keep', 'that broke']);
  assert.deepEqual(await told(its), ['unanswered', 'to keep', 'that broke'], 'it is there for its own model');
});
