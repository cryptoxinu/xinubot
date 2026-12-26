import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PREFIX_CAP } from '../../../daemon/src/prompt/assemble.ts';
import type { Seen } from '../../../daemon/test/support/scripted-provider/script.ts';
import { budgetOf, holds } from '../../src/metrics.ts';
import { sayMetric } from '../../src/say.ts';
import { calls, says } from '../../src/world/story.ts';
import { newWorld } from '../../src/world/world.ts';

const HOUR_MS = 60 * 60_000;
/** The estimate of the daemon: 3.5 bytes for a token (L05). The live suite counts with the model's own tokenizer. */
const BYTES_PER_TOKEN = 3.5;
const head = (s: Seen): string => s.head.map((h) => h.body).join('\n');

test('prefix.stays: every request of a bot begins with the same bytes, in each thread, hour and start of the daemon', async (t) => {
  const w = await newWorld(t, {
    mail: 'From: Sam. Is noon all right?',
    turns: [
      ...[calls('fixture_read', { op: 'read' }), says('One mail.'), says('Noon.'), says('Later.')],
      ...[says('Again.'), says('After a start.'), says('After a kill.')],
    ],
  });
  const thread = await w.thread();
  const say = async (where: string, text: string): Promise<void> =>
    w.runIs((await w.phone.send(where, text))['runId'] as string, 'succeeded');
  await say(thread, 'What came in?');
  await say(thread, 'When is lunch?');
  // Another day and another session, so nothing of the time or of the thread may stand in it.
  await w.later(26 * HOUR_MS);
  await say(thread, 'And tomorrow?');
  await say(await w.thread(), 'Once more?');
  await w.stop();
  await w.start();
  await say(thread, 'Are you there?');
  await w.kill();
  await w.start();
  await say(await w.thread(w.mac), 'And now?');
  w.provider.check();

  const heads = w.provider.seen.map(head);
  const different = heads.filter((h) => h !== heads[0]).length;
  const tokens = Math.ceil(Buffer.byteLength(heads[0] ?? '') / BYTES_PER_TOKEN);
  const tools = w.provider.seen[0]?.tools.length ?? Infinity;
  sayMetric(t, 'prefix.changes', different, heads.length);
  sayMetric(t, 'prefix.whole_daemon', tokens);
  sayMetric(t, 'prefix.tools', tools);
  assert.equal(different, 0);
  assert.ok(tools <= 20, String(tools));
  assert.ok(tokens <= PREFIX_CAP, String(tokens));
  const { gate } = budgetOf('prefix.whole_daemon') ?? assert.fail();
  assert.ok(gate !== null && holds(gate, tokens), `${tokens} tokens, and ${gate?.value} are allowed`);
  // The mark that lets the provider keep it stands at its end.
  assert.ok(w.provider.seen.every((s) => s.head.at(-1)?.mark === true));
  // Within the life of the cache the second request already reads it.
  assert.ok((w.provider.used[1]?.cachedRead ?? 0) >= tokens * 0.8, JSON.stringify(w.provider.used[1]));
});
