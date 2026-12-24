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
  const threadOf = new Map<string, string>();
  for (let i = 0; i < 2 * CARDS; i++) {
    const thread = await w.thread();
    const { runId } = await w.phone.send(thread, 'ask me');
    await w.runIs(runId as string, 'needs_owner');
    const card = String((await w.one('SELECT id FROM cards WHERE run_id = ?', runId as string))['id']);
    cards.push(card);
    threadOf.set(card, thread);
  }
  for (let i = 0; i < STREAMS; i++) await w.phone.send(await w.thread(), 'stream');
  await w.sees('three threads stream', async () => {
    const n = (await w.one("SELECT count(*) AS n FROM runs WHERE state = 'running'"))['n'];
    return Number(n) >= STREAMS && w.mac.frames('message.delta').length > 0;
  });

  const from = [w.phone, w.mac].map((d) => d.frames().length);
  const change = async (d: ScriptedDevice, mine: string[]): Promise<Made> => {
    const talk = await w.thread(d);
    const made: Made = { threads: new Set([talk]), states: [] };
    for (const card of mine) made.threads.add(threadOf.get(card) ?? assert.fail(card));
    // From the number that its own last change got: what it hears of itself later is not what is measured.
    const own = new Map<string, number>();
    const put = async (key: string, value: JsonObject): Promise<void> => {
      const { rev } = await d.putState(key, value, own.get(key));
      own.set(key, Number(rev));
      made.states.push({ key, rev: Number(rev) });
    };
    let { seq } = await d.send(talk, 'the first');
    for (let i = 0; i < CHANGES - 1; i++) {
      const card = i % 20 === 7 ? mine.pop() : undefined;
      if (card !== undefined) await d.answer(card, { option: 'Yes' });
      else if (i % 10 === 3) ({ seq } = await d.send(talk, `message ${i}`));
      else if (i % 10 === 5) await put(`read:${talk}`, { seq: Number(seq) });
      else if (i % 10 === 9) {
        // Both write this one, so each goes by what it has heard.
        own.delete('roster');
        await put('roster', { sections: [], pinned: [], hidden: [] }).catch(late);
      } else await put(`unsent:${talk}`, unsent(`word ${i}`));
    }
    return made;
  };
  const [byPhone, byMac] = await Promise.all([
    change(w.phone, cards.slice(0, CARDS)),
    change(w.mac, cards.slice(CARDS)),
  ]);
  const running = await w.one("SELECT count(*) AS n FROM runs WHERE state = 'running'");
  assert.ok(Number(running['n']) >= STREAMS, 'they stream until the last change');
  const head = Number((await w.one('SELECT max(seq) AS n FROM events'))['n']);
  await w.sees('both have all', () => w.phone.cursor >= head && w.mac.cursor >= head);

  // What a device has done itself says nothing of how fast the other one hears of it.
  const waitsOf = async (name: string, d: ScriptedDevice, by: Made, start = 0): Promise<number[]> => {
    const newest = (): Map<string, number> =>
      new Map(statesIn(d.frames('state.changed')).map((s) => [s.key, s.rev]));
    // One that a newer one of the same key overtook need not come, and the newest has to.
    const hasAll = (): boolean => by.states.every((s) => (newest().get(s.key) ?? 0) >= s.rev);
    await w.sees('the last states', hasAll).catch(() => assert.fail(`${name} has not heard of each state`));
    const keys = new Set(by.states.map((s) => s.key));
    const revs = new Set(by.states.map((s) => `${s.key} ${s.rev}`));
    const theirs = d.frames().slice(start);
    const states = theirs.filter((f) => statesIn([f]).some((s) => revs.has(`${s.key} ${s.rev}`)));
    const events = theirs.filter(
      ({ frame }) => frame['type'] !== 'message.delta' && by.threads.has(frame['threadId'] as string),
    );
    assert.ok(states.length >= keys.size && events.length >= CHANGES / 10, `${name}: ${events.length}`);
    return [...states, ...events].map(({ at, frame }) => at - Number(frame['at']));
  };
  const heard = [
    ...(await waitsOf('the Phone', w.phone, byMac, from[0])),
    ...(await waitsOf('the Mac', w.mac, byPhone, from[1])),
  ];
  const waits = heard.sort((a, b) => a - b);
  assert.ok(waits.length >= CHANGES, String(waits.length));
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
/** What a device changed: threads that only it wrote in, and states with the number that each got. */
interface Made {
  threads: Set<string>;
  states: { key: string; rev: number }[];
}
const statesIn = (frames: readonly { frame: JsonObject }[]): { key: string; rev: number }[] =>
  frames.flatMap(({ frame }) =>
    frame['type'] === 'state.changed' ? [frame['payload'] as { key: string; rev: number }] : [],
  );
/** Both change the one order of the roster, so one of them may come second. */
const late = (e: unknown): void => {
  if ((e as { code?: string }).code !== 'conflict') throw e;
};
