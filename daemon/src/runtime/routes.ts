import type { Operation, ThreadModelRequest } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { Visibility, hidden } from '../gateway/private.ts';
import type { Prices } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { type RouteInput, mount } from '../routes.ts';
import type { Store, Tx } from '../store/index.ts';
import type { LabelStore } from '../tools/types.ts';
import { beginsAnew } from '../voices/reply-to.ts';
import { sameModel } from './context.ts';
import { extraDay } from './extra-day.ts';
import type { PickModels } from './resolve-models.ts';
import { type BuiltPrefix, type Sessions, threadUpdated } from './session.ts';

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
      beginsAnew(t, threadId);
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
        const extra = p
          .store()
          .readTx((r) =>
            extraDay(r, { clock: p.clock, prices: p.prices() }, { threadId }, { primary, writing }),
          );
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
