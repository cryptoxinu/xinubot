import assert from 'node:assert/strict';
import { type TestContext, test } from 'node:test';
import { bytesFor, systemTokens, toolTokens } from '../../src/prompt/estimate.ts';
import { promptPart } from '../../src/prompt/parts.ts';
import type { Prefix } from '../../src/prompt/types.ts';
import { cacheShare } from '../../../evals/src/cache-share.ts';
import { sayMetric } from '../../../evals/src/say.ts';
import day from '../scripts/day-chat.json' with { type: 'json' };
import trace from '../scripts/ten-turns.json' with { type: 'json' };
import { BACKGROUND, type LoopTest, MAIN, calls, loopLab, says } from '../support/loop-lab.ts';
import type { ScriptEvent, Turn } from '../support/scripted-provider/script.ts';
import { fakeTool, words } from '../support/tool-start.ts';

const MINUTE = 60_000;
/** The provider of these tests counts as the estimate does, so that the sizes of a trace are what is counted. */
const COUNTS = { tokensPerByte: 1 / 3.5, cacheMinTokens: 1_024 };
/** Names, ids and brackets around the words take a little of each size. */
const AROUND = 25;
const text = (tokens: number, mark = 'word'): string =>
  `${mark} `.repeat(1_000 + tokens).slice(0, bytesFor(Math.max(1, tokens - AROUND)));

interface Shape {
  prefix: number;
  volatile: number;
  digest?: number;
  requests: { adds: number; writes: number }[];
}
interface Row {
  runId: string;
  at: number;
  input: number;
  cachedRead: number;
  cacheWrite: number;
  output: number;
  costMicro: number;
  estimated: boolean;
}

const sizeOf = (p: Pick<Prefix, 'tools' | 'system'>): number => toolTokens(p.tools) + systemTokens(p.system);

async function lab(t: TestContext, shape: Shape, more: ScriptEvent[] = []) {
  let n = 0;
  /** What each call of the tool will bring, in the order of the script. */
  const sizes: number[] = [];
  const look = fakeTool('look', {
    read: { does: () => words(text(sizes.shift() ?? assert.fail('no such call'), `page${++n}`)) },
  });
  let fill = 0;
  const x = await loopLab(t, [], {
    // Its marks decide what is cached, so that these figures also say whether ours lie in the right places.
    wire_: 'anthropic',
    models: [
      { ...MAIN, ...COUNTS },
      { ...BACKGROUND, ...COUNTS },
    ],
    tools: [look],
    extend() {
      promptPart('memory', () => Promise.resolve({ memory: text(fill, 'fact'), spaceIndex: '' }));
      promptPart('volatile', () =>
        Promise.resolve({ recall: text(shape.volatile - 30, 'recall'), openLoops: '', labels: NOTHING }),
      );
      promptPart('opening', () =>
        Promise.resolve({
          ...{ text: text(shape.digest ?? 1_500, 'digest'), labels: NOTHING },
          throughTseq: Number.MAX_SAFE_INTEGER,
        }),
      );
    },
  });
  x.policy.allow('look.read');
  // The prefix is filled up to its size with memory.
  const first = x.thread();
  x.script.add(says('measured'));
  await x.ask(first, 'measure');
  fill = shape.prefix - sizeOf((await x.context(first)).session.prefix) + AROUND;

  const turn = (requests: Shape['requests']): Turn[] =>
    requests.map(({ writes }, i) => {
      if (i === requests.length - 1) return says(text(writes, 'answer'), more);
      const call = calls({ name: 'look', args: { op: 'read', text: text(writes, 'because') } });
      return { events: [...more, ...call.events] };
    });
  let asked = 0;
  const ask = async (thread: string, requests = shape.requests): Promise<string> => {
    x.script.add(...turn(requests));
    sizes.push(...requests.slice(1).map((r) => r.adds));
    const run = await x.ask(thread, text(requests[0]?.adds ?? 0, `ask${++asked}`));
    assert.equal(x.run(run).state, 'succeeded', x.f.lines.slice(-8).join(''));
    x.script.check();
    return run;
  };
  /** So many turns, each within a minute of the last. */
  const burst = async (thread: string, turns: number): Promise<string[]> => {
    const runs: string[] = [];
    for (let i = 0; i < turns; i++) {
      if (i > 0) await x.clock.advance(40_000);
      runs.push(await ask(thread));
    }
    return runs;
  };
  return { x, ask, burst };
}
const NOTHING = { spaces: [], private: false, untrusted: false, privateSources: [] };

const rows = (x: LoopTest, from: number): Row[] =>
  x.store.readTx((r) =>
    r
      .prepare('SELECT * FROM usage WHERE created_at >= ? ORDER BY rowid')
      .all([from])
      .map((u) => ({
        ...{ runId: String(u['run_id']), at: Number(u['created_at']), input: Number(u['input']) },
        ...{ cachedRead: Number(u['cached_read']), cacheWrite: Number(u['cache_write']) },
        ...{ output: Number(u['output']), costMicro: Number(u['cost_micro']) },
        estimated: u['estimated'] === 1,
      })),
  );
const dollars = (r: readonly Row[]): number => r.reduce((n, u) => n + u.costMicro, 0) / 1_000_000;

async function play(t: TestContext, waits: Partial<Record<string, number>>) {
  const { x, burst } = await lab(t, trace);
  await x.clock.advance(10 * MINUTE);
  const from = x.clock.now();
  const thread = x.thread();
  const runs: string[] = [];
  for (let n = 1; n <= trace.turns; n++) {
    runs.push(...(await burst(thread, 1)));
    await x.clock.advance((waits[String(n)] ?? 40 / 60) * MINUTE);
  }
  const used = rows(x, from);
  return { x, cost: dollars(used), byTurn: runs.map((id) => used.filter((u) => u.runId === id)), thread };
}

test('cost.gap_ratio, cache.share_on_fake: the ten-turn trace, warm and with gaps', async (t) => {
  const warm = await play(t, trace.waits.warm);
  const shares = warm.byTurn.map(cacheShare);
  console.log(`cache share by turn: ${shares.map((s) => (s === 'unknown' ? s : s.toFixed(2))).join(' ')}`);
  const least = shares
    .slice(2)
    .reduce((a, s) => (a === 'unknown' || s === 'unknown' ? 'unknown' : Math.min(a, s)));
  sayMetric(t, 'cache.read_share', least ?? 'unknown', shares.length - 2);
  for (const s of shares.slice(2)) assert.ok(s !== 'unknown' && s >= 0.7, String(s));
  assert.equal(warm.x.sessions(warm.thread).length, 1);

  const gaps = await play(t, trace.waits.gaps);
  const later = await play(t, trace.waits.later);
  console.log(
    `ten turns: warm $${warm.cost.toFixed(3)}, two waits of 20 minutes $${gaps.cost.toFixed(3)}`,
    `(${(gaps.cost / warm.cost).toFixed(2)} times), two of 40 minutes $${later.cost.toFixed(3)}`,
  );
  sayMetric(t, 'cost.gap_ratio', gaps.cost / warm.cost);
  assert.equal(gaps.x.sessions(gaps.thread).length, 1);
  assert.equal(later.x.sessions(later.thread).length, 3);
  assert.ok(warm.cost < 0.32, String(warm.cost));
  assert.ok(gaps.cost <= 1.5 * warm.cost);
  assert.ok(later.cost <= gaps.cost);
});

test('cache.share_on_fake: a provider that does not count is reported as unknown', async (t) => {
  const { x, burst } = await lab(t, trace, [{ usage: 'omit' }]);
  await x.clock.advance(MINUTE);
  const from = x.clock.now();
  await burst(x.thread(), 1);
  assert.equal(cacheShare(rows(x, from)), 'unknown');
  assert.equal(cacheShare([]), 'unknown');
});

/** The chat of the normal day, and after some of its sessions one turn more. */
async function playDay(t: TestContext, more?: { sessions: string[]; requests: Shape['requests'] }) {
  const { x, ask, burst } = await lab(t, day);
  const threads = new Map<string, string>();
  for (const { thread } of day.sessions) if (!threads.has(thread)) threads.set(thread, x.thread());
  // The day before, so that every session of the day opens with a digest and two exchanges.
  for (const id of threads.values()) await burst(id, 2);
  const at = (time: string): number => {
    const [h = 0, m = 0] = time.split(':').map(Number);
    return (h * 60 + m) * MINUTE;
  };
  await x.clock.advance(7 * 60 * MINUTE);
  const midnight = x.clock.now();
  for (const { at: time, thread, bursts } of day.sessions) {
    await x.clock.advance(Math.max(0, midnight + at(time) - x.clock.now()));
    const id = threads.get(thread) ?? assert.fail(thread);
    for (const [i, turns] of bursts.entries()) {
      if (i > 0) await x.clock.advance(20 * MINUTE - 2 * 40_000);
      await burst(id, turns);
    }
    if (more?.sessions.includes(time) === true) {
      await x.clock.advance(40_000);
      await ask(id, more.requests);
    }
  }
  const sessions = [...threads.values()].flatMap((id) => x.sessions(id));
  return { used: rows(x, midnight), sessions, midnight };
}

test('cost.chat_share, cost.day_plus: the chat of the normal day, and what an edit of a workbook and a search for a document add', async (t) => {
  const { used, sessions, midnight } = await playDay(t);
  const cost = dollars(used);
  const share = cacheShare(used);
  console.log(`the chat of a normal day: $${cost.toFixed(2)}, cache share ${String(share).slice(0, 4)}`);
  sayMetric(t, 'cost.day_chat', cost);
  assert.equal(new Set(used.map((u) => u.runId)).size, 40);
  assert.equal(used.length, 120);
  assert.equal(sessions.filter((s) => Number(s['started_at']) >= midnight).length, 10);
  assert.ok(sessions.every((s) => s['reason'] !== 'compaction'));
  assert.ok(cost <= 2, String(cost));
  // The provider keeps nothing for 20 minutes, so the first request of each burst reads nothing, and no other one does.
  const bursts = day.sessions.reduce((n, s) => n + s.bursts.length, 0);
  const cold = used.filter((u) => u.cachedRead === 0).length;
  assert.equal(cold, bursts, `${cold} requests read nothing of what was kept, and ${bursts} should`);

  const { requests, short, long } = day.edits;
  const addedIn = async (at: string[], adds: Shape['requests']) => {
    const plus = await playDay(t, { sessions: at, requests: adds });
    const compacted = plus.sessions.filter((s) => s['reason'] === 'compaction').length;
    const each = (dollars(plus.used) - cost) / at.length;
    return { each, more: plus.used.length - used.length, compacted };
  };
  const inShort = await addedIn(short, requests);
  const inLong = await addedIn(long, requests);
  console.log(`an edit adds $${inShort.each.toFixed(3)}, in a long session $${inLong.each.toFixed(3)}`);
  sayMetric(t, 'cost.day_plus.edit', inShort.each, short.length);
  sayMetric(t, 'cost.day_plus.edit_long', inLong.each, long.length);
  assert.deepEqual([inShort.more, inShort.compacted], [short.length * requests.length, 0]);
  assert.ok(inShort.each > 0 && inShort.each <= 0.05, String(inShort.each));
  assert.equal(
    inLong.compacted,
    long.length,
    'the next turn of such a session is dear, whatever it is about',
  );

  const { sessions: at, requests: looks } = day.searches;
  const search = await addedIn(at, looks);
  console.log(`a search for a document adds $${search.each.toFixed(4)}`);
  sayMetric(t, 'cost.day_plus.search', search.each, at.length);
  assert.ok(looks.length <= 3);
  assert.deepEqual([search.more, search.compacted], [at.length * looks.length, 0]);
  assert.ok(search.each > 0 && search.each <= 0.02, String(search.each));
});
