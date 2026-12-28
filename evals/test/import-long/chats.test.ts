import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sayMetric } from '../../src/say.ts';
import { begins, endsBesideAChat, folderOf, importWorld } from '../../src/world/old-folders.ts';

/** Together a little under the 200 MB that come over at most. */
const [FILES, MESSAGES, CHARS, MOST_MS] = [990, 200, 900, 5 * 60_000];

test('import-load.chats: 200 MB of old conversations within five minutes, with a chat beside them', async (t) => {
  const words =
    'the keel the mast the oar a rope and a sail that nobody has mended since the spring tide '.repeat(12);
  let bytes = 0;
  const root = folderOf(t, FILES, (n) => {
    const day = new Date(Date.UTC(2024, 0, 1) + n * 86_400_000).toISOString().slice(0, 10);
    const text = Array.from({ length: MESSAGES }, (_, i) =>
      JSON.stringify({
        ...{ type: 'message', timestamp: `${day}T10:00:00Z` },
        message: { role: i % 2 === 0 ? 'user' : 'assistant', content: `${n}-${i} ${words}`.slice(0, CHARS) },
      }),
    ).join('\n');
    bytes += Buffer.byteLength(text);
    return { path: `sessions/${day}.jsonl`, text };
  });
  assert.ok(bytes > 190_000_000 && bytes <= 200_000_000, `${bytes} bytes`);
  const w = await importWorld(t);
  const first = await begins(w, '/imports', { kind: 'folder', input: { root, space: 'personal' } });
  const looked = await endsBesideAChat(w, first, { mostMs: MOST_MS, chat: false });
  const id = await begins(w, `/imports/${first}/keep`, { proposalIds: [], conversations: true });
  const { report, tookMs, answerMs } = await endsBesideAChat(w, id, { mostMs: MOST_MS, chat: true });
  const chats = report['chats'] as { kept: number; messages: number; leftOut: number };
  assert.deepEqual([chats.kept, chats.messages, chats.leftOut], [FILES, FILES * MESSAGES, 0]);
  assert.equal(w.provider.seen.length, 1, 'the import asked a model');
  sayMetric(t, 'import.chats_look_ms', looked.tookMs);
  sayMetric(t, 'import.chats_ms', looked.tookMs + tookMs);
  sayMetric(t, 'import.chats_answer_ms', answerMs);
  assert.ok(looked.tookMs + tookMs < MOST_MS, 'both together take more than five minutes');
});

test('import-load.one_file: an export of nearly 100 MB in one file comes over, with a chat beside it', async (t) => {
  const [CHATS, TURNS] = [3_700, 24];
  const words = 'the keel the mast the oar a rope and a sail '.repeat(20);
  let bytes = 0;
  const root = folderOf(t, 1, () => {
    const all = Array.from({ length: CHATS }, (_, n) => {
      const at = Date.UTC(2024, 0, 1) / 1000 + n * 3600;
      const nodes = Array.from({ length: TURNS }, (_x, i): [string, object] => [
        `${n}-${i}`,
        {
          ...{ id: `${n}-${i}`, parent: i === 0 ? null : `${n}-${i - 1}`, children: [] },
          message: {
            ...{
              author: { role: i % 2 === 0 ? 'user' : 'assistant' },
              create_time: at + i,
              recipient: 'all',
            },
            ...{ content: { content_type: 'text', parts: [`${n}-${i} ${words}`] }, metadata: {} },
          },
        },
      ]);
      return { id: `c-${n}`, current_node: `${n}-${TURNS - 1}`, mapping: Object.fromEntries(nodes) };
    });
    const text = JSON.stringify(all);
    bytes = Buffer.byteLength(text);
    return { path: 'conversations.json', text };
  });
  assert.ok(bytes > 90_000_000 && bytes <= 100_000_000, `${bytes} bytes`);
  const w = await importWorld(t);
  const first = await begins(w, '/imports', { kind: 'folder', input: { root, space: 'personal' } });
  const looked = await endsBesideAChat(w, first, { mostMs: MOST_MS, chat: false });
  const id = await begins(w, `/imports/${first}/keep`, { proposalIds: [], conversations: true });
  const { report, tookMs, answerMs } = await endsBesideAChat(w, id, { mostMs: MOST_MS, chat: true });
  const chats = report['chats'] as { kept: number; messages: number; leftOut: number };
  assert.deepEqual([chats.kept, chats.messages, chats.leftOut], [CHATS, CHATS * TURNS, 0]);
  sayMetric(t, 'import.one_file_ms', looked.tookMs + tookMs);
  sayMetric(t, 'import.one_file_answer_ms', answerMs);
});
