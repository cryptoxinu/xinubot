import type { Operation, ThreadModelRequest } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { ModelRef, Prices, TokenUsage } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store, Tx } from '../store/index.ts';
import type { LabelStore } from '../tools/types.ts';
import { sameModel } from './context.ts';
import type { PickModels } from './resolve-models.ts';
import { type BuiltPrefix, type Sessions, threadUpdated } from './session.ts';

const DAY_MS = 24 * 60 * 60_000;
const DAYS = 7;

type Reader = Pick<Tx, 'prepare'>;

interface Parts {
  clock: Clock;
  store: () => Store;
  pickModels: PickModels;
  prices: () => Prices;
  labels: LabelStore;
  sessions: Sessions;
}

/** The thread, for a device that may see it. */
function threadOf(r: Reader, id: string, deviceId: string): { bot: string; space: string } {
  const row = r.prepare('SELECT bot, space FROM threads WHERE id = ?').get([id]);
  if (row === undefined || !new Visibility(r, deviceId).thread(id)) return hidden('thread');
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
function extraDay(p: Parts, threadId: string, primary: ModelRef, writing: ModelRef): number {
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
  mount<RouteInput<Operation>, { sessionNo: number }>('POST /threads/{id}/reset', {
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
      const { prefix, labels } = prepared as BuiltPrefix;
      p.labels.startSession(t, threadId, labels);
      const { no } = p.sessions.open(t, { threadId, reason: 'reset', prefix, labels });
      return { status: 200, response: { sessionNo: no } };
    },
  });

  mount<RouteInput<ThreadModelRequest>, { choice: 'writing' | null; extraDayMicro: number }>(
    'PUT /threads/{id}/model',
    {
      async prepare({ params, body }, c) {
        const threadId = params['id'] ?? '';
        const { bot, space } = p.store().readTx((r) => threadOf(r, threadId, c.deviceId));
        // As the bot has it here, whatever this thread was switched to before.
        const [talk, write] = await Promise.all(
          (['talk', 'write_out'] as const).map((role) => p.pickModels(role, { bot, threadId: '', space })),
        );
        const [primary, writing] = [talk?.chain[0], write?.chain[0]];
        if (primary === undefined || writing === undefined || sameModel(primary, writing)) {
          if (body.choice === null) return 0;
          throw new XinuError('invalid_argument', 'no model is set up for writing');
        }
        const extra = extraDay(p, threadId, primary, writing);
        return body.choice === 'writing' ? extra : -extra;
      },
      handle(t, { params, body: { choice } }, c, prepared) {
        const threadId = params['id'] ?? '';
        threadOf(t, threadId, c.deviceId);
        t.prepare('UPDATE threads SET model_choice = ? WHERE id = ?').run([choice, threadId]);
        // It takes the place of a model that was chosen for this talk.
        t.prepare(
          "DELETE FROM model_choices WHERE scope_kind = 'thread' AND scope_id = ? AND role = 'talk'",
        ).run([threadId]);
        threadUpdated(t, threadId);
        return { status: 200, response: { choice, extraDayMicro: prepared as number } };
      },
    },
  );
}
