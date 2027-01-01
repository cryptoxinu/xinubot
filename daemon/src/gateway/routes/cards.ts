import type {
  CardAnswerRequest,
  CardNotifyAnswer,
  CardRecord,
  DecisionRequest,
  DigestCard,
  Json,
  JsonObject,
  MessageBlock,
  Operation,
} from '@xinu/proto';
import { canonicalJson, parseSignedBody, sha256Hex } from '@xinu/proto/signing';
import { XinuError, mustBeInTime } from '../../errors.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import { type CardPatch, type SqlDriver, type Tx, cardRecord } from '../../store/index.ts';
import type { Taken } from '../../vault/intake.ts';
import { isBlind, spaceOf } from '../accept.ts';
import { WHO_WRITES, actOnAnswer, askedAs } from '../asked.ts';
import { CardPushes } from '../card-pushes.ts';
import { readMeta, writeMeta } from '../meta.ts';
import { onCardAnswer } from '../mount.ts';
import { ownerPressed } from '../owner-act.ts';
import type { Parts } from '../parts.ts';
import {
  type AnswerRef,
  type CardAnswer,
  acknowledged,
  answerRefs,
  cardAnswers,
  noticeActs,
} from '../ports.ts';
import { Visibility, hidden } from '../private.ts';

const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The two answers that an expired card still takes, once (R-129). */
const AFTER_EXPIRY: Partial<Record<CardRecord['kind'], string>> = { draft: 'reopen', approval: 'ask_again' };

/** Whether the card takes this answer no more. A button that a notice keeps works after its "OK" too (R-155). */
function isSettled(card: CardRecord, answer: Json): boolean {
  if (card.state === 'open') return false;
  if (card.kind === 'notice' && noticeActs.get(card.body.code)?.alsoSettled === true) {
    const said = noticeAction(card, answer);
    if (said !== undefined && said !== 'ack') return false;
  }
  const action = isObject(answer) ? answer['action'] : undefined;
  return card.state !== 'expired' || action === undefined || action !== AFTER_EXPIRY[card.kind];
}

export function visibleCard(r: Pick<SqlDriver, 'prepare'>, id: string, deviceId: string): CardRecord {
  const row = r.prepare('SELECT * FROM cards WHERE id = ?').get([id]);
  if (row === undefined) return hidden('card');
  const card = cardRecord(row);
  return new Visibility(r, deviceId).card(card) ? card : hidden('card');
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
const optionIn = (card: CardRecord, words: string): string | undefined =>
  card.kind === 'question' ? card.body.options?.find((o) => o.trim() === words.trim()) : undefined;
/** What the owner says in their own words on a question, which goes through the vault's intake like a message. */
function ownWords(card: CardRecord, answer: Json): string | null {
  if (card.kind !== 'question' || !card.body.allowFreeText || !isObject(answer)) return null;
  if (Object.keys(answer).length !== 1) return null;
  const { text } = answer;
  return typeof text === 'string' && text.trim() !== '' && optionIn(card, text) === undefined ? text : null;
}

function answerQuestion(t: Tx, card: CardRecord, answer: Json, c: CallContext): ReturnType<CardAnswer> {
  if (card.kind !== 'question' || !isObject(answer) || Object.keys(answer).length !== 1) return wrongForm();
  const { option, text } = answer;
  const words = typeof text === 'string' ? text.trim() : '';
  const chosen = option === undefined ? optionIn(card, words) : card.body.options?.find((o) => o === option);
  const own = words !== '' && card.body.allowFreeText ? (text as string) : undefined;
  const said = chosen ?? own;
  if (said === undefined || said.length > 100_000) return wrongForm();
  if (actOnAnswer(t, card, said, c) === 'superseded') return 'stays';
  return { final: { ...card.body, answer: said } };
}

/** Notices also accept a plain acknowledgement unless the owner must decide an uncertain outcome. */
function noticeAction(card: CardRecord, answer: Json) {
  if (card.kind !== 'notice' || !isObject(answer)) return undefined;
  if (Object.keys(answer).filter((key) => key !== 'about').length !== 1) return undefined;
  const { text } = answer;
  const said = typeof text === 'string' ? text.trim() : answer['action'];
  const { code, actions } = card.body;
  if (said === 'ack' && !(code === 'outcome_unknown' && actions.includes('look_again'))) return said;
  return actions.find((a) => a === said);
}

function answerNotice(
  { newcomers }: Pick<Parts, 'newcomers'>,
  t: Tx,
  card: CardRecord,
  answer: Json,
  c: CallContext,
): 'final' | 'stays' {
  const action = noticeAction(card, answer);
  // What the button is about goes along with the tap: a notice that several share can be about another one by now.
  const about = isObject(answer) ? answer['about'] : undefined;
  if (card.kind === 'notice' && about !== undefined && about !== card.body.opens?.id && action !== 'ack')
    throw new XinuError('conflict', 'something else has come since. Look again');
  if (card.kind !== 'notice' || action === undefined) return wrongForm();
  if (card.body.device !== undefined && action !== 'not_me') newcomers.vouches(t, card.body.device, c);
  if (action === 'ack' || action === 'keep') return 'final';
  if (action === 'open') return 'stays';
  const does = noticeActs.get(card.body.code);
  if (does === undefined) throw new XinuError('unsupported', 'no part of this version does this yet');
  const became = does.act(t, card, action, c) ?? 'final';
  if (action === 'undo') ownerPressed(t, { kind: 'undo', ref: card.id, deviceId: c.deviceId });
  return card.state === 'open' ? became : 'stays';
}

type Settled = Record<string, { by: string; at: number }>;
type Answered = { cardId: string; threadId: string; stays?: AnswerRef };

/**
 * Answers that count as the owner's own words: who writes, and in which house something is meant, as that can say which
 * door opens. They are proved like an order, over the card and the whole answer.
 */
const isProvable = (r: Pick<SqlDriver, 'prepare'>, card: CardRecord): boolean =>
  (card.kind === 'question' && askedAs(r, card.id) === WHO_WRITES) ||
  (card.kind === 'house' && card.body.ask?.kind === 'house');

/** Everything the owner does on a card. */
export function mountCards(p: Parts): void {
  const { host: h, words } = p;
  onCardAnswer('question', answerQuestion);
  onCardAnswer('notice', (t, card, answer, c) => answerNotice(p, t, card, answer, c));

  /**
   * One item of a digest. It says on the card that it is done, as every client shows it. The others stay as they are, and
   * the card itself is resolved with the last one that asks for something or can be put away.
   */
  function settleItem(t: Tx, card: CardRecord, item: string, deviceId: string, patch: CardPatch): void {
    const now = h().clock.now();
    const done = { ...readMeta<Settled>(t, `digest_done:${card.id}`, {}), [item]: { by: deviceId, at: now } };
    writeMeta(t, `digest_done:${card.id}`, done, now);
    if (card.kind !== 'digest') return;
    const body = { ...card.body, ...(patch.body as DigestCard | undefined) };
    const items = body.items.map((i) => (Object.hasOwn(done, i.id) ? { ...i, done: true } : i));
    const isOver = items.every(
      (i) => i.done === true || !(i.asksOwner || i.actions.some((a) => a !== 'open')),
    );
    const next = {
      ...(card.fallback === undefined ? {} : { fallback: card.fallback }),
      ...{ ...patch, body: { ...body, items } },
    };
    t.updateCard(card.id, isOver ? { ...next, state: 'resolved', resolvedBy: deviceId } : next);
  }

  /** Waits for the modules that work this answer, unless the handler refuses it anyway. */
  async function owner(card: CardRecord, answer: Json): Promise<void> {
    if (isSettled(card, answer)) return;
    await p.owners.need(cardAnswers.moduleOf(card.kind));
    if (card.kind === 'draft' && isObject(answer)) {
      const tap = answer['action'];
      if (tap === 'handoff' || tap === 'reported_sent' || tap === 'not_sent')
        await p.owners.need(answerRefs.moduleOf('handoff'));
    }
    const action = noticeAction(card, answer);
    if (card.kind !== 'notice' || action === undefined || action === 'open') return;
    if (action !== 'ack' && action !== 'keep') await p.owners.need(noticeActs.moduleOf(card.body.code));
    await p.owners.need(acknowledged.moduleOf(card.body.code));
  }

  /** Waits for who works the answer, and takes out of the owner's own words what belongs in the vault. */
  async function answers(
    { params, body }: RouteInput<CardAnswerRequest>,
    c: CallContext,
    how?: Parameters<typeof words.take>[2],
  ): Promise<Taken | undefined> {
    const card = h().store.readTx((r) => visibleCard(r, params['id'] ?? '', c.deviceId));
    await owner(card, body.answer);
    const text = isSettled(card, body.answer) ? null : ownWords(card, body.answer);
    if (text === null) return undefined;
    const blocks: MessageBlock[] = [{ type: 'text', text, inputKind: 'typed' }];
    const asked = card.kind === 'question' ? card.body.prompt : '';
    return words.take(c, { threadId: card.threadId, op: body.clientOpId, blocks, asked }, how);
  }

  mount<RouteInput<CardAnswerRequest>, Answered>('POST /cards/{id}/answer', {
    prepare: (q, c) => answers(q, c),
    undo: (prepared) => words.undo(prepared as Taken | undefined),
    again(e, q, c, prepared) {
      const how = words.retry(e, prepared as Taken | undefined);
      return how === null ? null : answers(q, c, how);
    },
    handle(t, { params, body }, c, prepared) {
      const taken = prepared as Taken | undefined;
      mustBeInTime(body.until, h().clock.now());
      const card = visibleCard(t, params['id'] ?? '', c.deviceId);
      if (c.kind === 'cli' && card.kind !== 'question' && card.kind !== 'notice') {
        throw new XinuError('policy_blocked', 'a command line answers questions and notices only');
      }
      const said = taken?.blocks[0];
      const answer = said?.type === 'text' ? { text: said.text } : body.answer;
      if (isSettled(card, answer)) refuseSettled(card);
      const fn = cardAnswers.get(card.kind);
      if (fn === undefined) throw new XinuError('unsupported', 'no part of this version does this yet');
      const item = card.kind === 'digest' && isObject(answer) ? answer['item'] : undefined;
      if (card.kind === 'digest') {
        if (typeof item !== 'string' || !card.body.items.some((i) => i.id === item)) return wrongForm();
        const before = readMeta<Settled>(t, `digest_done:${card.id}`, {})[item];
        if (before !== undefined) refuseSettled({ ...card, resolvedBy: before.by, resolvedAt: before.at });
      }
      p.devices.ownerActed(t, c.deviceId);
      const proof =
        body.session !== undefined && isProvable(t, card)
          ? h().optional('ownerSessions')?.proofOf(t, {
              deviceId: c.deviceId,
              op: body.clientOpId,
              threadId: card.id,
              words: body.answer,
              session: body.session,
            })
          : null;
      const outcome = fn(t, card, answer, proof?.startsWith('session:') ? { ...c, provedAnswer: true } : c);
      const settles = typeof outcome === 'object' && 'settles' in outcome;
      const isFinal =
        outcome === 'final' ||
        (typeof outcome === 'object' && 'final' in outcome) ||
        (settles && item !== undefined);
      const ranges = said?.type === 'text' && said.ranges !== undefined ? { answerRanges: said.ranges } : {};
      const patch =
        typeof outcome === 'object' && 'final' in outcome ? { body: { ...outcome.final, ...ranges } } : {};
      if (taken !== undefined) words.write(t, c, spaceOf(t, card.threadId, c.deviceId), taken);
      if (isFinal && typeof item === 'string') settleItem(t, card, item, c.deviceId, patch);
      else if (isFinal) t.updateCard(card.id, { ...patch, state: 'resolved', resolvedBy: c.deviceId });
      if (taken !== undefined) words.note(t, { cardId: card.id }, card.threadId, taken);
      if (isFinal && card.kind === 'notice')
        acknowledged.get(card.body.code)?.(t, visibleCard(t, card.id, c.deviceId));
      return {
        status: 200,
        response: {
          ...{ cardId: card.id, threadId: card.threadId },
          ...(typeof outcome === 'object' && 'stays' in outcome ? { stays: outcome.stays } : {}),
        },
        blind: taken !== undefined && isBlind(taken),
      };
    },
    async after(r) {
      // A run may wait for it.
      h().port('engine').notify(r.threadId);
      // An answer that comes once more after a start is told only when the module that has the rest is there.
      if (r.stays !== undefined) await p.owners.need(answerRefs.moduleOf(r.stays.ref));
    },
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
    async prepare({ params, body }, c) {
      const cardId = params['id'] ?? '';
      const mustBeOpen = (r: Pick<SqlDriver, 'prepare'>): void => {
        const card = visibleCard(r, cardId, c.deviceId);
        if (card.state !== 'open') refuseSettled(card);
      };
      h().store.readTx(mustBeOpen);
      const port = await p.owners.port('notify');
      if (port === null) throw new XinuError('unsupported', 'nothing sends notifications yet');
      const digest = sha256Hex(canonicalJson({ cardId, body: body as unknown as JsonObject }));
      const op = { deviceId: c.deviceId, clientOpId: body.clientOpId, digest };
      return pushes.send(port, cardId, op, mustBeOpen);
    },
    handle(t, { params, body }, c, sent) {
      pushes.settle(t, params['id'] ?? '', { deviceId: c.deviceId, clientOpId: body.clientOpId });
      return { status: 200, response: { sent: sent as CardNotifyAnswer['sent'] } };
    },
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
        .prepare("SELECT * FROM cards WHERE action_id = ? ORDER BY state = 'open' DESC, rowid DESC LIMIT 1")
        .get([actionId]);
      if (row !== undefined && row['state'] === 'resolved') refuseSettled(cardRecord(row));
      const port = h().optional('decision');
      if (port === null) throw new XinuError('unsupported', 'nothing can be decided yet');
      p.devices.ownerActed(t, c.deviceId);
      const { decision, authority, grant, selection, vaultWrap } = body;
      const d = { deviceId: c.deviceId, actionId };
      let decided;
      if (decision === 'deny') decided = port.deny(t, d);
      else {
        if (authority === undefined) throw new XinuError('needs_approval', 'this needs a signature');
        const signed = parseSignedBody(authority.body, ['approval', 'approval_series']);
        const about = signed.kind === 'approval' ? signed.actionId : signed.members[0]?.actionId;
        if (about !== actionId || signed.decision !== decision) {
          throw new XinuError('approval_mismatch', 'another decision was signed');
        }
        decided = port.decide(t, {
          ...{ ...d, decision, authority },
          ...(grant === undefined ? {} : { grant }),
          ...(selection === undefined ? {} : { selection }),
          ...(vaultWrap === undefined ? {} : { vaultWrap }),
        });
      }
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
