import type { Operation, ThreadModelRequest } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { ModelRef, Prices, TokenUsage } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import type { BotModel, Prefix, PromptSources } from '../prompt/types.ts';
import { mount } from '../routes.ts';
import type { Store, Tx } from '../store/index.ts';
import { NONE } from '../tools/labels.ts';
import type { LabelStore } from '../tools/types.ts';
import { type Sessions, threadUpdated } from './session.ts';

const DAY_MS = 24 * 60 * 60_000;
const DAYS = 7;

/** What the gateway hands to a route (L02). */
type Input<B> = { params: Record<string, string>; body: B };
type Reader = Pick<Tx, 'prepare'>;

interface Parts {
  clock: Clock;
  store: () => Store;
  sources: () => PromptSources;
  prices: () => Prices;
  labels: LabelStore;
  sessions: Sessions;
}

/** The thread, for a device that may see it. */
function threadOf(r: Reader, id: string, deviceId: string): { bot: string; space: string } {
  const row = r.prepare('SELECT bot, space, private_to FROM threads WHERE id = ?').get([id]);
  if (row === undefined || (row['private_to'] !== null && row['private_to'] !== deviceId))
    throw new XinuError('not_found', 'no such thread');
  return { bot: String(row['bot']), space: String(row['space']) };
}
function assertAtRest(r: Reader, threadId: string): void {
  const run = r
    .prepare(
      `SELECT 1 AS n FROM runs WHERE thread_id = ? AND state IN ('queued', 'running', 'needs_owner') LIMIT 1`,
    )
    .get([threadId]);
  if (run !== undefined) throw new XinuError('conflict', 'a run of this thread has not ended');
}

/** Five turns of the normal day (06-verification, 4.13), for a thread that has no requests of its own yet. */
function fiveTurns(): TokenUsage {
  const total = { input: 0, cachedRead: 0, cacheWrite: 0, output: 0, units: {} };
  let cached = 0;
  let fresh = 6_600 + 1_500 + 800;
  for (let turn = 0; turn < 5; turn++) {
    fresh += 700;
    for (const [adds, writes] of [
      [100, 100],
      [3_000, 100],
      [3_000, 400],
    ] as const) {
      fresh += adds;
      total.cachedRead += cached;
      total.cacheWrite += fresh;
      total.output += writes;
      cached += fresh;
      fresh = writes;
    }
  }
  return total;
}

/** What this thread's requests of the last days would cost more for each day with the writing model. */
function extraDay(p: Parts, threadId: string, m: BotModel & { writing: ModelRef }): number {
  const { primary, writing } = m;
  const dearer = (u: TokenUsage): number =>
    p.prices().exact(writing, u).micro - p.prices().exact(primary, u).micro;
  const rows = p.store().readTx((r) =>
    r
      .prepare(
        `SELECT u.input, u.cached_read, u.cache_write, u.output FROM usage u JOIN runs r ON r.id = u.run_id
         WHERE r.thread_id = ? AND u.created_at >= ? AND u.estimated = 0
           AND ((u.provider = ? AND u.model = ?) OR (u.provider = ? AND u.model = ?))`,
      )
      .all([
        ...[threadId, p.clock.now() - DAYS * DAY_MS, primary.provider, primary.model],
        ...[writing.provider, writing.model],
      ]),
  );
  if (rows.length === 0) return dearer(fiveTurns());
  const sum = rows.reduce(
    (n, r) =>
      n +
      dearer({
        ...{ input: Number(r['input']), cachedRead: Number(r['cached_read']) },
        ...{ cacheWrite: Number(r['cache_write']), output: Number(r['output']), units: {} },
      }),
    0,
  );
  return Math.round(sum / DAYS);
}

export function mountRoutes(p: Parts): void {
  mount<Input<Operation>, { sessionNo: number }>('POST /threads/{id}/reset', {
    async prepare({ params }, c) {
      const { bot, space } = p.store().readTx((r) => {
        const thread = threadOf(r, params['id'] ?? '', c.deviceId);
        assertAtRest(r, params['id'] ?? '');
        return thread;
      });
      return p.sessions.build(bot, space);
    },
    handle(t, { params }, c, prepared) {
      const threadId = params['id'] ?? '';
      threadOf(t, threadId, c.deviceId);
      assertAtRest(t, threadId);
      p.labels.startSession(t, threadId, NONE);
      const prefix = prepared as Prefix;
      const { no } = p.sessions.open(t, { threadId, reason: 'reset', prefix, labels: NONE });
      return { status: 200, response: { sessionNo: no } };
    },
  });

  mount<Input<ThreadModelRequest>, { choice: 'writing' | null; extraDayMicro: number }>(
    'PUT /threads/{id}/model',
    {
      async prepare({ params, body }, c) {
        const threadId = params['id'] ?? '';
        const { bot } = p.store().readTx((r) => threadOf(r, threadId, c.deviceId));
        const { model } = await p.sources().bot(bot);
        const { writing } = model;
        if (writing === undefined) {
          if (body.choice === null) return 0;
          throw new XinuError('invalid_argument', 'no model is set up for writing');
        }
        const extra = extraDay(p, threadId, { ...model, writing });
        return body.choice === 'writing' ? extra : -extra;
      },
      handle(t, { params, body: { choice } }, c, prepared) {
        const threadId = params['id'] ?? '';
        threadOf(t, threadId, c.deviceId);
        t.prepare('UPDATE threads SET model_choice = ? WHERE id = ?').run([choice, threadId]);
        threadUpdated(t, threadId);
        return { status: 200, response: { choice, extraDayMicro: prepared as number } };
      },
    },
  );
}
