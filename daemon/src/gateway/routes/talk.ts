import type {
  CancelAnswer,
  CancelRequest,
  Json,
  MessageAccepted,
  MessageRequest,
  SteerRequest,
  ThreadAnswer,
  ThreadRequest,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { Tx } from '../../store/index.ts';
import type { Taken } from '../../vault/intake.ts';
import { type OwnerWords, isBlind } from '../accept.ts';
import { openThread, originAt } from '../open-thread.ts';
import type { Parts } from '../parts.ts';
import { Visibility, hidden } from '../private.ts';

const ACTIVE = ['queued', 'running', 'needs_owner'];

type Again = NonNullable<ReturnType<OwnerWords['retry']>>;

/** What is kept of an accepted message. `isMoved`: it is taken in in another talk than the one that it was sent to. */
type Accepted = {
  messageId: string;
  runId: string;
  seq: number;
  threadId: string;
  stops: boolean;
  isMoved?: true;
};
const present = (_: unknown, { messageId, runId, seq, threadId, isMoved }: Accepted): Json =>
  ({
    ...{ messageId, runId, seq },
    ...(isMoved === true ? { threadId } : {}),
  }) satisfies MessageAccepted;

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
    handle(t, { body }, c) {
      const { bot, space, title, from } = body;
      const { thread, isCut } = openThread(t, h(), {
        ...{ bot, space },
        ...(title === undefined ? {} : { title }),
        ...(from === undefined ? {} : { from: originAt(t, from, c.deviceId) }),
      });
      return { status: 201, response: { thread }, blind: isCut };
    },
  });

  type Said = Pick<MessageRequest, 'clientOpId' | 'blocks' | 'session' | 'way'>;
  /** The order as the app signed it, before the vault took anything out of it. */
  const orderOf = ({ clientOpId: op, blocks, session, way }: Said, threadId: string, c: CallContext) => ({
    ...{ deviceId: c.deviceId, op, threadId, words: blocks },
    ...(session === undefined ? {} : { session }),
    ...(way === undefined ? {} : { way }),
  });
  /** Whether the owner proved that these words are theirs, in the transaction that stores them (R-703). */
  const proofOf = (t: Tx, said: Said, threadId: string, c: CallContext): { proof?: string } => {
    const proof =
      h()
        .optional('ownerSessions')
        ?.proofOf(t, orderOf(said, threadId, c)) ?? null;
    return proof === null ? {} : { proof };
  };

  /** What came while the app was closed does not join work that the owner has ordered: it has a talk of its own (R-707). */
  const talkOf = (t: Tx, threadId: string, proof: string | undefined, { deviceId }: CallContext): string =>
    h().optional('ownerSessions')?.ownTalk(t, { threadId, proof, deviceId }) ?? threadId;

  /** The thread of a run that this device sees and that still takes something in. */
  function steered(r: Pick<Tx, 'prepare'>, runId: string, deviceId: string): string {
    const { threadId, active } = visibleRun(r, runId, deviceId);
    if (!active) throw new XinuError('conflict', 'the run has ended');
    return threadId;
  }

  // A voice in the room can silence playback. Only the owner can end the work.
  const stopsWork = (threadId: string, blocks: MessageRequest['blocks']): string | null =>
    blocks.some((b) => b.type === 'text' && (b.heard === 'open' || b.heard === 'name'))
      ? null
      : h().port('engine').stopsRun(threadId, blocks);

  function said(q: RouteInput<MessageRequest>, c: CallContext, how?: Again, last?: Taken): Promise<Taken> {
    const { clientOpId: op, blocks } = q.body;
    h()
      .optional('ownerSessions')
      ?.check(orderOf(q.body, q.params['id'] ?? '', c));
    const m = { ...{ threadId: q.params['id'] ?? '', op }, blocks };
    // A word that stops a run waits for no other message.
    const isInLine = stopsWork(m.threadId, blocks) === null;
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
      const { clientOpId, composerRev, beside: isBeside = false } = body;
      const sentTo = params['id'] ?? '';
      const stops = stopsWork(sentTo, taken.blocks);
      const { blocks } = taken;
      // A word that stops asks for nothing, so it needs no proof either.
      const { proof } = stops === null ? proofOf(t, body, sentTo, c) : {};
      const threadId = stops === null ? talkOf(t, sentTo, proof, c) : sentTo;
      const beside =
        stops === null
          ? h()
              .optional('delegation')
              ?.beside(t, { threadId, deviceId: c.deviceId, blocks, beside: isBeside })
          : null;
      const m = {
        ...{ clientOpId, threadId },
        ...(beside == null ? {} : { beside: (messageId: string) => beside(t, messageId) }),
        ...(composerRev === undefined ? {} : { composerRev }),
        ...(stops === null ? {} : { stops }),
        ...(proof === undefined ? {} : { proof }),
      };
      const response: Accepted = {
        ...{ ...words.accept(t, c, m, taken), threadId, stops: stops !== null },
        ...(threadId === sentTo ? {} : { isMoved: true }),
      };
      return { status: 202, response, blind: isBlind(taken) };
    },
    after(r, c) {
      const engine = h().port('engine');
      if (r.stops) engine.cancel(r.runId, c.deviceId);
      else engine.notify(r.threadId);
    },
    present,
  });

  const steers = (q: RouteInput<SteerRequest>, c: CallContext, how?: Again): Promise<Taken> => {
    const threadId = h().store.readTx((r) => steered(r, q.params['id'] ?? '', c.deviceId));
    h()
      .optional('ownerSessions')
      ?.check(orderOf(q.body, threadId, c));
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
      const sentTo = steered(t, runId, c.deviceId);
      const proof = proofOf(t, body, sentTo, c);
      const threadId = talkOf(t, sentTo, proof.proof, c);
      // One that another run began leaves it to the next run, which the client is then told of.
      const response: Accepted = {
        ...words.accept(t, c, { clientOpId: body.clientOpId, threadId, ...proof }, taken),
        ...{ threadId, stops: false },
        ...(threadId === sentTo ? {} : { isMoved: true }),
      };
      return { status: 202, response, blind: isBlind(taken) };
    },
    after(r) {
      const engine = h().port('engine');
      if (r.isMoved === true) engine.notify(r.threadId);
      else engine.steer(r.runId, r.messageId);
    },
    present,
  });

  mount<RouteInput<CancelRequest>, CancelAnswer>('POST /runs/{id}/cancel', {
    handle(t, { params, body: { knownSeq } }, c) {
      const runId = params['id'] ?? '';
      const { threadId, active } = visibleRun(t, runId, c.deviceId);
      const isNewer =
        active &&
        knownSeq !== undefined &&
        joinedSince(t, { runId, threadId, seq: knownSeq, but: c.deviceId });
      // Stored with the answer: a daemon that dies before `after` does not go on with what the owner has stopped.
      if (!isNewer && h().port('engine').underWay(runId))
        h().port('linkedRuns').cancelIn(t, runId, c.deviceId);
      return {
        status: 202,
        response: isNewer ? { runId, stopped: false, reason: 'newer_message' } : { runId, stopped: true },
      };
    },
    after(r, c) {
      const engine = h().port('engine');
      if (r.stopped && engine.underWay(r.runId)) engine.cancel(r.runId, c.deviceId);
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
