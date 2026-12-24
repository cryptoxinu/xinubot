import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { ScriptEvent, Turn } from '../../../daemon/test/support/scripted-provider/script.ts';
import type { ScriptedDevice } from '../../../daemon/test/support/scripted-client.ts';
import { sayMetric } from '../../src/say.ts';
import { calls, says } from '../../src/world/story.ts';
import { newWorld } from '../../src/world/world.ts';

/** What each device changes: messages, card answers, read marks, unsent text and the order of the roster (rule 21). */
const CHANGES = 200;
const CARDS = 10;
const STREAMS = 3;
/** One block of text, longer than the changes take, with a pause after each piece. */
const PIECES = 1200;
const PAUSE_MS = 50;
const unsent = (text: string): JsonObject => ({ text, ranges: [], attachments: [] });
const long = (): Turn => ({
  events: [
    { raw: [{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }] },
    ...Array.from({ length: PIECES }, (): ScriptEvent[] => [
      { raw: [{ ...PIECE, delta: { type: 'text_delta', text: 'and so it goes on, ' } }] },
      { stall_ms: PAUSE_MS },
    ]).flat(),
  ],
});
const PIECE = { type: 'content_block_delta', index: 0 };

test('sync.daemon_ms: a change of one device is with the other in a second, while three threads stream', async (t) => {
  const w = await newWorld(t, {
    turns: (seen) => {
      const asked = seen.blocks.findLast((b) => b.role === 'user' && b.type === 'text')?.body ?? '';
      if (asked.includes('stream')) return long();
      const isAnswer = seen.blocks.at(-1)?.type !== 'text';
      return asked.includes('ask me') && !isAnswer
        ? calls('ask_owner', { op: 'ask', prompt: 'Shall I?', options: ['Yes', 'No'] })
        : says('Good.');
    },
  });
  await w.phone.connect();
  await w.mac.connect();
  const cards: string[] = [];
  for (let i = 0; i < 2 * CARDS; i++) {
    const { runId } = await w.phone.send(await w.thread(), 'ask me');
    await w.runIs(runId as string, 'needs_owner');
    cards.push(String((await w.one('SELECT id FROM cards WHERE run_id = ?', runId as string))['id']));
  }
  for (let i = 0; i < STREAMS; i++) await w.phone.send(await w.thread(), 'stream');
  await w.sees('three threads stream', async () => {
    const n = (await w.one("SELECT count(*) AS n FROM runs WHERE state = 'running'"))['n'];
    return Number(n) >= STREAMS && w.mac.frames('message.delta').length > 0;
  });

  const from = [w.phone, w.mac].map((d) => d.frames().length);
  const change = async (d: ScriptedDevice, mine: string[]): Promise<void> => {
    const talk = await w.thread(d);
    let { seq } = await d.send(talk, 'the first');
    for (let i = 0; i < CHANGES - 1; i++) {
      const card = i % 20 === 7 ? mine.pop() : undefined;
      if (card !== undefined) await d.answer(card, { option: 'Yes' });
      else if (i % 10 === 3) ({ seq } = await d.send(talk, `message ${i}`));
      else if (i % 10 === 5) await d.putState(`read:${talk}`, { seq: Number(seq) });
      else if (i % 10 === 9) await d.putState('roster', { sections: [], pinned: [], hidden: [] }).catch(late);
      else await d.putState(`unsent:${talk}`, unsent(`word ${i}`));
    }
  };
  await Promise.all([change(w.phone, cards.slice(0, CARDS)), change(w.mac, cards.slice(CARDS))]);
  const running = await w.one("SELECT count(*) AS n FROM runs WHERE state = 'running'");
  assert.ok(Number(running['n']) >= STREAMS, 'they stream until the last change');
  const head = Number((await w.one('SELECT max(seq) AS n FROM events'))['n']);
  await w.sees('both have all', () => w.phone.cursor >= head && w.mac.cursor >= head);

  const waits = [w.phone, w.mac]
    .flatMap((d, i) => d.frames().slice(from[i]))
    .filter(({ frame }) => typeof frame['at'] === 'number' && frame['type'] !== 'message.delta')
    .map(({ at, frame }) => at - Number(frame['at']))
    .sort((a, b) => a - b);
  assert.ok(waits.length >= 2 * CHANGES, String(waits.length));
  const p95 = waits[Math.ceil(waits.length * 0.95) - 1] ?? Infinity;
  sayMetric(t, 'sync.daemon_ms', p95, waits.length);
  // The provider still has much to say, and nobody waits for it.
  await w.kill();
  for (let i = 0; i < PIECES; i++) {
    w.clock.move(PAUSE_MS);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  assert.ok(p95 <= 1000, String(p95));
});
/** Both change the one order of the roster, so one of them may come second. */
const late = (e: unknown): void => {
  if ((e as { code?: string }).code !== 'conflict') throw e;
};
