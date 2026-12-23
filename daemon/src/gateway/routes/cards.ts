import type {
  ApprovalBody,
  CardAnswerRequest,
  CardNotifyAnswer,
  CardRecord,
  DecisionRequest,
  Json,
  JsonObject,
  Operation,
} from '@xinu/proto';
import { parseSignedBody } from '@xinu/proto/signing';
import { XinuError } from '../../errors.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { type SqlDriver, type Tx, cardRecord } from '../../store/index.ts';
import { readMeta, writeMeta } from '../meta.ts';
import { onCardAnswer } from '../mount.ts';
import type { Parts } from '../parts.ts';
import { type AnswerRef, answerRefs, cardAnswers, noticeActs } from '../ports.ts';
import { Visibility, hidden } from '../private.ts';

const AGAIN_MS = 30_000;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The two answers that an expired card still takes, once (R-129). */
const AFTER_EXPIRY: Partial<Record<CardRecord['kind'], string>> = { draft: 'reopen', approval: 'ask_again' };

export function visibleCard(r: Pick<SqlDriver, 'prepare'>, id: string, deviceId: string): CardRecord {
  const row = r.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
  if (row === undefined) return hidden('card');
  const card = cardRecord(row);
  return new Visibility(r, deviceId).thread(card.threadId) ? card : hidden('card');
}

/** Tells a device that came second who was first, and when (rule 21). */
function refuseSettled(card: CardRecord): never {
  const { resolvedBy, resolvedAt, state } = card;
  throw new XinuError('conflict', 'the card has its answer', {
    state,
    ...(resolvedBy === undefined ? {} : { resolvedBy }),
    ...(resolvedAt === undefined ? {} : { resolvedAt }),
  });
}

const wrongForm = (): never => {
  throw new XinuError('invalid_argument', 'the answer does not fit the card');
};

/** `{ option }`, one of those on the card, or `{ text }` where the card allows the owner's own words. */
function answerQuestion(t: Tx, card: CardRecord, answer: Json): 'final' {
  if (card.kind !== 'question' || !isObject(answer) || Object.keys(answer).length !== 1) return wrongForm();
  const { option, text } = answer;
  const chosen = typeof option === 'string' && card.body.options?.includes(option) === true;
  const own =
    typeof text === 'string' && text.trim() !== '' && text.length <= 100_000 && card.body.allowFreeText;
  if (!chosen && !own) return wrongForm();
  t.updateCard(card.id, { body: { ...card.body, answer: (chosen ? option : text) as string } });
  return 'final';
}

/** `{ action }`, one of those on the notice; `ack` always. */
function answerNotice(t: Tx, card: CardRecord, answer: Json, c: CallContext): 'final' | 'stays' {
  if (card.kind !== 'notice' || !isObject(answer) || Object.keys(answer).length !== 1) return wrongForm();
  const action = card.body.actions.find((a) => a === answer['action']);
  if (answer['action'] === 'ack' || action === 'keep') return 'final';
  if (action === undefined || action === 'ack') return wrongForm();
  if (action === 'open') return 'stays';
  const act = noticeActs.get(card.body.code);
  if (act === undefined) throw new XinuError('unsupported', 'no part of this version does this yet');
  act(t, card, action, c);
  return 'final';
}

type Settled = Record<string, { by: string; at: number }>;
type Answered = { cardId: string; threadId: string; stays?: AnswerRef };

/** Everything the owner does on a card. */
export function mountCards(p: Parts): void {
  const h = p.host;
  onCardAnswer('question', answerQuestion);
  onCardAnswer('notice', answerNotice);

  /** One item of a digest. The card itself is resolved with the last item that asked for something. */
  function settleItem(t: Tx, card: CardRecord, item: string, deviceId: string): void {
    const now = h().clock.now();
    const done = { ...readMeta<Settled>(t, `digest_done:${card.id}`, {}), [item]: { by: deviceId, at: now } };
    writeMeta(t, `digest_done:${card.id}`, done, now);
    if (card.kind !== 'digest') return;
    if (card.body.items.every((i) => !i.asksOwner || Object.hasOwn(done, i.id))) {
      t.updateCard(card.id, { state: 'resolved', resolvedBy: deviceId });
    }
  }

  mount<RouteInput<CardAnswerRequest>, Answered>('POST /cards/{id}/answer', {
    handle(t, { params, body }, c) {
      const card = visibleCard(t, params['id'] ?? '', c.deviceId);
      if (c.kind === 'cli' && card.kind !== 'question' && card.kind !== 'notice') {
        throw new XinuError('policy_blocked', 'a command line answers questions and notices only');
      }
      const answer = body.answer;
      const action = isObject(answer) ? answer['action'] : undefined;
      const late = card.state === 'expired' && action !== undefined && action === AFTER_EXPIRY[card.kind];
      if (card.state !== 'open' && !late) refuseSettled(card);
      const fn = cardAnswers.get(card.kind);
      if (fn === undefined) throw new XinuError('unsupported', 'no part of this version does this yet');
      const item = card.kind === 'digest' && isObject(answer) ? answer['item'] : undefined;
      if (card.kind === 'digest') {
        if (typeof item !== 'string' || !card.body.items.some((i) => i.id === item)) return wrongForm();
        const before = readMeta<Settled>(t, `digest_done:${card.id}`, {})[item];
        if (before !== undefined) refuseSettled({ ...card, resolvedBy: before.by, resolvedAt: before.at });
      }
      const outcome = fn(t, card, answer, c);
      p.devices.ownerActed(t, c.deviceId);
      if (outcome === 'final' && typeof item === 'string') settleItem(t, card, item, c.deviceId);
      else if (outcome === 'final') t.updateCard(card.id, { state: 'resolved', resolvedBy: c.deviceId });
      return {
        status: 200,
        response: {
          ...{ cardId: card.id, threadId: card.threadId },
          ...(typeof outcome === 'object' ? { stays: outcome.stays } : {}),
        },
      };
    },
    // A run may wait for it.
    after: (r) => h().port('engine').notify(r.threadId),
    present(t, r, c) {
      if (r.stays === undefined) return { cardId: r.cardId };
      const expand = answerRefs.get(r.stays.ref);
      if (expand === undefined) throw new XinuError('not_found', 'what it handed over is gone');
      return expand(t, r.stays.id, c.deviceId);
    },
  });

  mount<RouteInput<Operation>, { cardId: string }>('POST /cards/{id}/seen', {
    handle(t, { params }, c) {
      const card = visibleCard(t, params['id'] ?? '', c.deviceId);
      t.append({ type: 'card.seen', threadId: card.threadId, payload: { card, deviceId: c.deviceId } });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { cardId: card.id } };
    },
  });

  const again = new Map<string, { at: number; sent: Promise<{ deviceId: string; at: number }[]> }>();
  mount<RouteInput<Operation>, CardNotifyAnswer>('POST /cards/{id}/notify', {
    async prepare({ params }, c) {
      const { store, clock } = h();
      const card = store.readTx((r) => visibleCard(r, params['id'] ?? '', c.deviceId));
      if (card.state !== 'open') refuseSettled(card);
      const port = h().optional('notify');
      if (port === null) throw new XinuError('unsupported', 'nothing sends notifications yet');
      const now = clock.now();
      for (const [id, { at }] of again) if (at <= now - AGAIN_MS) again.delete(id);
      const there = again.get(card.id);
      if (there !== undefined) return there.sent;
      const sent = port.cardAgain(card.id);
      again.set(card.id, { at: now, sent });
      try {
        return await sent;
      } catch (e) {
        again.delete(card.id);
        throw e;
      }
    },
    handle: (_t, _q, _c, sent) => ({ status: 200, response: { sent: sent as CardNotifyAnswer['sent'] } }),
  });

  type Decided = { threadId: string | null; undoUntil?: number };
  mount<RouteInput<DecisionRequest>, Decided>('POST /actions/{id}/decision', {
    handle(t, { params, body }, c) {
      const actionId = params['id'] ?? '';
      const seen = new Visibility(t, c.deviceId);
      const there = t.prepare('SELECT 1 FROM actions WHERE id = ?').get([actionId]);
      if (there === undefined || !seen.shows('actionId', actionId)) hidden('action');
      const row = t
        .prepare(
          "SELECT * FROM cards WHERE action_id = ? ORDER BY state = 'open' DESC, created_at DESC LIMIT 1",
        )
        .get([actionId]);
      if (row !== undefined && row['state'] === 'resolved') refuseSettled(cardRecord(row));
      const port = h().optional('decision');
      if (port === null) throw new XinuError('unsupported', 'nothing can be decided yet');
      const { decision, authority, grant } = body;
      const d = { deviceId: c.deviceId, actionId };
      let decided;
      if (decision === 'deny') decided = port.deny(t, d);
      else {
        if (authority === undefined) throw new XinuError('needs_approval', 'this needs a signature');
        const signed: ApprovalBody = parseSignedBody(authority.body, ['approval']);
        if (signed.actionId !== actionId || signed.decision !== decision) {
          throw new XinuError('approval_mismatch', 'another decision was signed');
        }
        decided = port.decide(t, { ...d, decision, authority, ...(grant === undefined ? {} : { grant }) });
      }
      p.devices.ownerActed(t, c.deviceId);
      const { undoUntil } = decided;
      return {
        status: 200,
        response: {
          threadId: seen.threadOf('actionId', actionId),
          ...(undoUntil === undefined ? {} : { undoUntil }),
        },
      };
    },
    after(r) {
      if (r.threadId !== null) h().port('engine').notify(r.threadId);
    },
    present: (_, { undoUntil }) => (undoUntil === undefined ? {} : { undoUntil }),
  });
}
