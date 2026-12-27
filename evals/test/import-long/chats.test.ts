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
