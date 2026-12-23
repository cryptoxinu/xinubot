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
import { type CardPatch, type SqlDriver, type Tx, cardRecord } from '../../store/index.ts';
import { CardPushes } from '../card-pushes.ts';
import { readMeta, writeMeta } from '../meta.ts';
import { onCardAnswer } from '../mount.ts';
import type { Parts } from '../parts.ts';
import { type AnswerRef, type CardAnswer, answerRefs, cardAnswers, noticeActs } from '../ports.ts';
import { Visibility, hidden } from '../private.ts';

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

/**
 * `{ option }`, one of those on the card, or `{ text }`. Words that are an option choose it; others are the owner's own,
 * where the card allows them. So who sends words need not know the card, nor send others when it sends them again.
 */
function answerQuestion(_t: Tx, card: CardRecord, answer: Json): ReturnType<CardAnswer> {
  if (card.kind !== 'question' || !isObject(answer) || Object.keys(answer).length !== 1) return wrongForm();
  const { option, text } = answer;
  const words = typeof text === 'string' ? text.trim() : '';
  const chosen = card.body.options?.find((o) => (option === undefined ? o.trim() === words : o === option));
  const own = words !== '' && card.body.allowFreeText ? (text as string) : undefined;
  const said = chosen ?? own;
  return said === undefined || said.length > 100_000
    ? wrongForm()
    : { final: { ...card.body, answer: said } };
}

/** `{ action }`, one of those on the notice, or `{ text }` with its name; `ack` always. */
function answerNotice(t: Tx, card: CardRecord, answer: Json, c: CallContext): 'final' | 'stays' {
  if (card.kind !== 'notice' || !isObject(answer) || Object.keys(answer).length !== 1) return wrongForm();
  const { text } = answer;
  const said = typeof text === 'string' ? text.trim() : answer['action'];
  const action = card.body.actions.find((a) => a === said);
  if (said === 'ack' || action === 'keep') return 'final';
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
  function settleItem(t: Tx, card: CardRecord, item: string, deviceId: string, patch: CardPatch): void {
    const now = h().clock.now();
    const done = { ...readMeta<Settled>(t, `digest_done:${card.id}`, {}), [item]: { by: deviceId, at: now } };
    writeMeta(t, `digest_done:${card.id}`, done, now);
    if (card.kind !== 'digest') return;
    if (card.body.items.every((i) => !i.asksOwner || Object.hasOwn(done, i.id))) {
      t.updateCard(card.id, { ...patch, state: 'resolved', resolvedBy: deviceId });
    } else if (patch.body !== undefined) t.updateCard(card.id, patch);
  }

  /** Waits for the module that takes the answer, unless the handler refuses it anyway. */
  async function owner(card: CardRecord): Promise<void> {
    await p.owners.need(cardAnswers.moduleOf(card.kind));
    if (card.kind === 'notice') await p.owners.need(noticeActs.moduleOf(card.body.code));
  }

  mount<RouteInput<CardAnswerRequest>, Answered>('POST /cards/{id}/answer', {
    prepare: ({ params }, c) =>
      owner(h().store.readTx((r) => visibleCard(r, params['id'] ?? '', c.deviceId))),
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
      const isFinal = outcome === 'final' || (typeof outcome === 'object' && 'final' in outcome);
      const patch = typeof outcome === 'object' && 'final' in outcome ? { body: outcome.final } : {};
      if (isFinal && typeof item === 'string') settleItem(t, card, item, c.deviceId, patch);
      else if (isFinal) t.updateCard(card.id, { ...patch, state: 'resolved', resolvedBy: c.deviceId });
      return {
        status: 200,
        response: {
          ...{ cardId: card.id, threadId: card.threadId },
          ...(typeof outcome === 'object' && 'stays' in outcome ? { stays: outcome.stays } : {}),
        },
      };
    },
    // A run may wait for it.
    after: (r) => h().port('engine').notify(r.threadId),
    present(t, r, c) {
      if (r.stays === undefined) return { cardId: r.cardId };
      const expand = answerRefs.get(r.stays.ref);
      if (expand === undefined) throw new XinuError('not_found', 'what it handed over is gone');
      p.owners.mustBeReady(answerRefs.moduleOf(r.stays.ref));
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

  const pushes = new CardPushes(h);
  mount<RouteInput<Operation>, CardNotifyAnswer>('POST /cards/{id}/notify', {
    async prepare({ params }, c) {
      const card = h().store.readTx((r) => visibleCard(r, params['id'] ?? '', c.deviceId));
      if (card.state !== 'open') refuseSettled(card);
      const port = await p.owners.port('notify');
      if (port === null) throw new XinuError('unsupported', 'nothing sends notifications yet');
      return pushes.send(port, card.id);
    },
    handle: (_t, _q, _c, sent) => ({ status: 200, response: { sent: sent as CardNotifyAnswer['sent'] } }),
  });

  type Decided = { threadId: string | null; undoUntil?: number };
  mount<RouteInput<DecisionRequest>, Decided>('POST /actions/{id}/decision', {
    prepare: () => p.owners.port('decision'),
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
