import type { MessageRequest, Operation, SteerRequest, ThreadAnswer, ThreadRequest } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { idMaker } from '../../ids.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import type { Taken } from '../../vault/intake.ts';
import { titleInShort } from '../../vault/short.ts';
import { type OwnerWords, isBlind } from '../accept.ts';
import type { Parts } from '../parts.ts';
import { Visibility, hidden } from '../private.ts';
import { threadRecord } from '../records.ts';

/** As long as a client may send one. */
const LONGEST_TITLE = 200;
const ACTIVE = ['queued', 'running', 'needs_owner'];

type Again = NonNullable<ReturnType<OwnerWords['retry']>>;

/** What is kept of an accepted message. The client gets the first three. */
type Accepted = { messageId: string; runId: string; seq: number; threadId: string; stops: boolean };

function visibleRun(
  t: Pick<Tx, 'prepare'>,
  id: string,
  deviceId: string,
): { threadId: string; active: boolean } {
  const row = t.prepare('SELECT thread_id, state FROM runs WHERE id = ?').get([id]);
  if (row === undefined) return hidden('run');
  const threadId = String(row['thread_id']);
  if (!new Visibility(t, deviceId).thread(threadId)) return hidden('run');
  return { threadId, active: ACTIVE.includes(String(row['state'])) };
}

/** Threads, messages, and what steers or stops a run. */
export function mountTalk(p: Parts): void {
  const { host: h, words } = p;

  mount<RouteInput<ThreadRequest>, ThreadAnswer>('POST /threads', {
    handle(t, { body }) {
      const { clock } = h();
      h().optional('roster')?.require(t, body.bot, body.space);
      const id = idMaker(clock)('thr');
      const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
      const { title = '' } = body;
      const short = titleInShort(title, LONGEST_TITLE);
      t.prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
         VALUES (?, ?, ?, ?, 1, ?, '[]', ?)`,
      ).run([id, body.bot, body.space, t.clean(short), JSON.stringify(labels), clock.now()]);
      const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
      t.append({ type: 'thread.created', threadId: id, payload: { thread } });
      return { status: 201, response: { thread }, blind: short !== title };
    },
  });

  /** The thread of a run that this device sees and that still takes something in. */
  function steered(r: Pick<Tx, 'prepare'>, runId: string, deviceId: string): string {
    const { threadId, active } = visibleRun(r, runId, deviceId);
    if (!active) throw new XinuError('conflict', 'the run has ended');
    return threadId;
  }

  function said(q: RouteInput<MessageRequest>, c: CallContext, how?: Again, last?: Taken): Promise<Taken> {
    const { clientOpId: op, blocks } = q.body;
    const m = { ...{ threadId: q.params['id'] ?? '', op }, blocks };
    // A word that stops a run waits for no other message.
    const isInLine = h().port('engine').stopsRun(m.threadId, blocks) === null;
    return isInLine ? words.takeInOrder(c, m, how, last) : words.take(c, m, how);
  }
  mount<RouteInput<MessageRequest>, Accepted>('POST /threads/{id}/messages', {
    prepare: (q, c) => said(q, c),
    undo: (prepared, _, again) => words.undo(prepared as Taken | undefined, again),
    again(e, q, c, prepared) {
      const last = prepared as Taken | undefined;
      const how = words.retry(e, last);
      return how === null ? null : said(q, c, how, last);
    },
    handle(t, { params, body }, c, prepared) {
      const taken = prepared as Taken;
      const { clientOpId, composerRev } = body;
      const threadId = params['id'] ?? '';
      const stops = h().port('engine').stopsRun(threadId, taken.blocks);
      const m = {
        ...{ clientOpId, threadId },
        ...(composerRev === undefined ? {} : { composerRev }),
        ...(stops === null ? {} : { stops }),
      };
      const response = { ...words.accept(t, c, m, taken), threadId, stops: stops !== null };
      return { status: 202, response, blind: isBlind(taken) };
    },
    after(r, c) {
      const { store } = h();
      const engine = h().port('engine');
      if (!r.stops) engine.notify(r.threadId);
      else if (store.readTx((t) => visibleRun(t, r.runId, c.deviceId)).active)
        engine.cancel(r.runId, c.deviceId);
    },
    present: (_, { messageId, runId, seq }) => ({ messageId, runId, seq }),
  });

  const steers = (q: RouteInput<SteerRequest>, c: CallContext, how?: Again): Promise<Taken> => {
    const threadId = h().store.readTx((r) => steered(r, q.params['id'] ?? '', c.deviceId));
    const m = { threadId, op: q.body.clientOpId, blocks: q.body.blocks };
    return words.take(c, m, how);
  };
  mount<RouteInput<SteerRequest>, Accepted>('POST /runs/{id}/steer', {
    prepare: (q, c) => steers(q, c),
    undo: (prepared) => words.undo(prepared as Taken | undefined),
    again(e, q, c, prepared) {
      const how = words.retry(e, prepared as Taken | undefined);
      return how === null ? null : steers(q, c, how);
    },
    handle(t, { params, body }, c, prepared) {
      const taken = prepared as Taken;
      const runId = params['id'] ?? '';
      const threadId = steered(t, runId, c.deviceId);
      const accepted = words.accept(t, c, { clientOpId: body.clientOpId, threadId }, taken);
      const response = { ...accepted, runId, threadId, stops: false };
      return { status: 202, response, blind: isBlind(taken) };
    },
    after: (r) => h().port('engine').steer(r.runId, r.messageId),
    present: (_, { messageId, runId, seq }) => ({ messageId, runId, seq }),
  });

  mount<RouteInput<Operation>, { runId: string }>('POST /runs/{id}/cancel', {
    handle(t, { params }, c) {
      const runId = params['id'] ?? '';
      visibleRun(t, runId, c.deviceId);
      return { status: 202, response: { runId } };
    },
    after(r, c) {
      const { store } = h();
      if (!store.readTx((t) => visibleRun(t, r.runId, c.deviceId)).active) return;
      h().port('engine').cancel(r.runId, c.deviceId);
    },
  });
}
