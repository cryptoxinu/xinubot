import type {
  CancelAnswer,
  CancelRequest,
  MessageRequest,
  SteerRequest,
  ThreadAnswer,
  ThreadRequest,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import { idMaker } from '../../ids.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import { Files } from '../files.ts';
import type { Parts } from '../parts.ts';
import { Visibility, hidden } from '../private.ts';
import { threadRecord } from '../records.ts';

const ACTIVE = ['queued', 'running', 'needs_owner'];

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
  const h = p.host;

  mount<RouteInput<ThreadRequest>, ThreadAnswer>('POST /threads', {
    handle(t, { body }) {
      const { clock } = h();
      h().optional('roster')?.require(t, body.bot, body.space);
      const id = idMaker(clock)('thr');
      const labels = { spaces: [], private: false, untrusted: false, privateSources: [] };
      t.prepare(
        `INSERT INTO threads (id, bot, space, title, session_no, labels, taint_sources, created_at)
         VALUES (?, ?, ?, ?, 1, ?, '[]', ?)`,
      ).run([id, body.bot, body.space, t.clean(body.title ?? ''), JSON.stringify(labels), clock.now()]);
      const thread = threadRecord(t.prepare('SELECT * FROM threads WHERE id = ?').get([id]) ?? {});
      t.append({ type: 'thread.created', threadId: id, payload: { thread } });
      return { status: 201, response: { thread } };
    },
  });

  /** A bot that was put away or removed begins nothing new. */
  function requireBot(t: Tx, threadId: string): void {
    const row = t.prepare('SELECT bot, space FROM threads WHERE id = ?').get([threadId]);
    if (row !== undefined) h().optional('roster')?.require(t, String(row['bot']), String(row['space']));
  }

  /** Checks what the message names, then stores it (rule 33). */
  function accept(
    t: Tx,
    c: CallContext,
    m: Parameters<Tx['acceptOwnerMessage']>[0],
  ): ReturnType<Tx['acceptOwnerMessage']> {
    const seen = new Visibility(t, c.deviceId);
    if (!seen.thread(m.threadId)) hidden('thread');
    const files = new Files({ store: h().store, r: t, deviceId: c.deviceId, now: h().clock.now() });
    for (const b of m.blocks)
      if (b.type === 'attachment' && !files.mayName(b.blob, m.threadId)) hidden('file');
    // A word that stops a run is heard whatever has become of the bot.
    if (m.stops === undefined) requireBot(t, m.threadId);
    const accepted = t.acceptOwnerMessage(m);
    p.devices.ownerActed(t, c.deviceId);
    return accepted;
  }

  mount<RouteInput<MessageRequest>, Accepted>('POST /threads/{id}/messages', {
    handle(t, { params, body }, c) {
      const { clientOpId, blocks, composerRev } = body;
      const threadId = params['id'] ?? '';
      const stops = h().port('engine').stopsRun(threadId, blocks);
      const m = {
        ...{ deviceId: c.deviceId, clientOpId, threadId, blocks },
        ...(composerRev === undefined ? {} : { composerRev }),
        ...(stops === null ? {} : { stops }),
      };
      return { status: 202, response: { ...accept(t, c, m), threadId, stops: stops !== null } };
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

  mount<RouteInput<SteerRequest>, Accepted>('POST /runs/{id}/steer', {
    handle(t, { params, body }, c) {
      const runId = params['id'] ?? '';
      const { threadId, active } = visibleRun(t, runId, c.deviceId);
      if (!active) throw new XinuError('conflict', 'the run has ended');
      const m = { deviceId: c.deviceId, clientOpId: body.clientOpId, threadId, blocks: body.blocks };
      return { status: 202, response: { ...accept(t, c, m), runId, threadId, stops: false } };
    },
    after: (r) => h().port('engine').steer(r.runId, r.messageId),
    present: (_, { messageId, runId, seq }) => ({ messageId, runId, seq }),
  });

  mount<RouteInput<CancelRequest>, CancelAnswer>('POST /runs/{id}/cancel', {
    handle(t, { params, body: { knownSeq } }, c) {
      const runId = params['id'] ?? '';
      const { threadId, active } = visibleRun(t, runId, c.deviceId);
      const isNewer =
        active &&
        knownSeq !== undefined &&
        joinedSince(t, { runId, threadId, seq: knownSeq, but: c.deviceId });
      return {
        status: 202,
        response: isNewer ? { runId, stopped: false, reason: 'newer_message' } : { runId, stopped: true },
      };
    },
    after(r, c) {
      const { store } = h();
      if (!r.stopped || !store.readTx((t) => visibleRun(t, r.runId, c.deviceId)).active) return;
      h().port('engine').cancel(r.runId, c.deviceId);
    },
  });
}

/**
 * Whether the owner asked something more of this run on another device after event `seq` (CHANGES 349). A message joins
 * the run at work in its thread, and names it only once the engine has taken it in.
 */
const joinedSince = (t: Tx, q: { runId: string; threadId: string; seq: number; but: string }): boolean =>
  t
    .prepare(
      `SELECT 1 FROM events e JOIN messages m ON m.id = json_extract(e.payload, '$.message.id')
       WHERE e.seq > ? AND e.thread_id = ? AND e.type = 'message.created'
         AND (m.run_id IS NULL OR m.run_id = ?) AND m.role = 'owner' AND m.device_id <> ? LIMIT 1`,
    )
    .get([q.seq, q.threadId, q.runId, q.but]) !== undefined;
