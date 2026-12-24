import type {
  CardRecord,
  MessageBlock,
  Operation,
  QuestionCard,
  VaultForgetAnswer,
  VaultPutBackAnswer,
  VaultPutBackRequest,
  VaultSaveAnswer,
  VaultSaveRequest,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { SqlDriver, Tx } from '../../store/index.ts';
import { type KeptWords } from '../../redact/kept.ts';
import { type TextRange, without } from '../../vault/chip.ts';
import type { Taken } from '../../vault/intake.ts';
import {
  type Source,
  blocksWith,
  forget,
  keptIn,
  keptInBlocks,
  mustShow,
  noteKept,
  putBack,
  readTake,
} from '../../vault/items.ts';
import { isBlind } from '../accept.ts';
import type { Parts } from '../parts.ts';
import { Visibility, hidden } from '../private.ts';
import { visibleCard } from './cards.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

interface OwnMessage {
  id: string;
  threadId: string;
  blocks: MessageBlock[];
}
/** A message of the owner that this device sees. */
function ownMessage(r: Reader, id: string, deviceId: string): OwnMessage {
  const row = r.prepare("SELECT thread_id, blocks FROM messages WHERE id = ? AND role = 'owner'").get([id]);
  if (row === undefined || !new Visibility(r, deviceId).thread(String(row['thread_id'])))
    return hidden('message');
  return {
    ...{ id, threadId: String(row['thread_id']) },
    blocks: JSON.parse(String(row['blocks'])) as MessageBlock[],
  };
}
const threadIn = (r: Reader, s: Source, deviceId: string): string =>
  'messageId' in s
    ? ownMessage(r, s.messageId, deviceId).threadId
    : visibleCard(r, s.cardId, deviceId).threadId;

/** The answer to a question with the owner's words where the item stood. */
function answerWith(
  card: CardRecord,
  item: string,
  words: readonly string[],
): { body: QuestionCard; answer: string; answerRanges: TextRange[] } {
  if (card.kind !== 'question') return hidden('item');
  const { answer = '', answerRanges = [] } = card.body;
  const { text, ranges } = without(answer, answerRanges, item, (n) => words[n] ?? '');
  return { body: { ...card.body, answer: text, answerRanges: ranges }, answer: text, answerRanges: ranges };
}
/** The words that are put back, in the sentences they come to stand in. */
function backIn(
  r: Reader,
  source: Source,
  item: string,
  said: readonly string[],
  deviceId: string,
): KeptWords[] {
  if ('messageId' in source) {
    const m = ownMessage(r, source.messageId, deviceId);
    return keptInBlocks(m.threadId, blocksWith(m.blocks, item, said));
  }
  const card = visibleCard(r, source.cardId, deviceId);
  const { answer, answerRanges } = answerWith(card, item, said);
  return keptIn(card.threadId, answer, answerRanges);
}

/** The taps on a chip, and "Save this" (rules 13 to 15). None of them answers with a value. */
export function mountVault(p: Parts): void {
  const h = p.host;
  const { intake, words } = p;

  type PutBack = { runId?: string; threadId: string };
  /** The owner's words, and what takes back that the redactor leaves them alone. */
  type Words = { said: string[]; unkeep: (() => void)[] };
  mount<RouteInput<VaultPutBackRequest>, PutBack>('POST /vault/items/{id}/put-back', {
    async prepare({ params, body }, c): Promise<Words> {
      const item = params['id'] ?? '';
      const source = sourceOf(body);
      const take = h().store.readTx((r) => {
        threadIn(r, source, c.deviceId);
        return readTake(r, item, source, h().clock.now());
      });
      const said = await intake.putBack(body.clientOpId, take);
      const back = h().store.readTx((r) => backIn(r, source, item, said, c.deviceId));
      return { said, unkeep: back.map((words) => h().port('redactor').keep(words)) };
    },
    undo(prepared) {
      for (const back of (prepared as Words | undefined)?.unkeep ?? []) back();
    },
    handle(t, { params, body }, c, prepared) {
      const item = params['id'] ?? '';
      const source = sourceOf(body);
      const { said } = prepared as Words;
      const threadId = threadIn(t, source, c.deviceId);
      let runId: string | null = null;
      if ('messageId' in source) {
        const { blocks } = ownMessage(t, source.messageId, c.deviceId);
        t.rewriteMessage(source.messageId, blocksWith(blocks, item, said));
        runId = t.readAgain(source.messageId);
      } else {
        const { body: answered } = answerWith(visibleCard(t, source.cardId, c.deviceId), item, said);
        t.updateCard(source.cardId, { body: answered });
      }
      noteKept(t, source, h().clock);
      putBack(t, item, source, { audit: h().port('audit'), clock: h().clock });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { threadId, ...(runId === null ? {} : { runId }) } };
    },
    after(r) {
      if (r.runId !== undefined) h().port('engine').notify(r.threadId);
    },
    present: (_, { runId }): VaultPutBackAnswer & Record<string, string> =>
      runId === undefined ? {} : { runId },
  });

  mount<RouteInput<Operation>, VaultForgetAnswer & { item: string }>('POST /vault/items/{id}/forget', {
    handle(t, { params }, c) {
      const item = params['id'] ?? '';
      const seen = new Visibility(t, c.deviceId);
      mustShow(t, item, (id) => seen.thread(id));
      const tombstoneId = forget(t, item, {
        ...{ audit: h().port('audit'), clock: h().clock },
        // Before the ledger of L34 there is no line, and the event names line 0.
        line: (id, refs) => h().optional('ledgerPort')?.purged(t, id, refs) ?? { n: 0 },
      });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { tombstoneId, item } };
    },
    after: ({ item }) => intake.forget(item),
    present: (_, { tombstoneId }) => ({ tombstoneId }),
  });

  type Saved = VaultSaveAnswer & { threadId: string };
  /** What "Save this" is about: a message that comes with it, or one that is stored. */
  function meant(
    r: Reader,
    body: VaultSaveRequest,
    c: CallContext,
  ): { threadId: string; blocks: MessageBlock[] } {
    if (body.message !== undefined) return body.message;
    const m = ownMessage(r, body.messageId ?? '', c.deviceId);
    if (m.blocks.some((b) => b.type === 'text' && b.ranges?.some((x) => x.kind === 'vault')))
      throw new XinuError('conflict', 'This message is already in the vault.');
    return m;
  }
  const save = (body: VaultSaveRequest, c: CallContext, how: object = {}): Promise<Taken> => {
    const { threadId, blocks } = h().store.readTx((r) => meant(r, body, c));
    return words.take(c, { threadId, blocks, op: body.clientOpId }, { ...how, whole: true });
  };
  mount<RouteInput<VaultSaveRequest>, Saved>('POST /vault/save', {
    prepare: ({ body }, c) => save(body, c),
    undo: (prepared) => words.undo(prepared as Taken | undefined),
    again(e, { body }, c, prepared) {
      const how = words.retry(e, prepared as Taken | undefined);
      return how === null ? null : save(body, c, how);
    },
    handle(t, { body }, c, prepared) {
      const taken = prepared as Taken;
      const item = taken.items[0]?.item;
      if (item === undefined)
        throw new XinuError('invalid_argument', 'There are no words in this message to save.');
      const { threadId, blocks } = meant(t, body, c);
      if (body.messageId === undefined) {
        const { messageId, runId } = words.accept(t, c, { threadId, clientOpId: body.clientOpId }, taken);
        return { status: 200, response: { messageId, item, runId, threadId }, blind: isBlind(taken) };
      }
      const { messageId } = body;
      // The message is the one that was sealed: only the intake and these routes change one, and neither did.
      if (JSON.stringify(blocks) === JSON.stringify(taken.blocks)) hidden('message');
      words.write(t, spaceIn(t, threadId), taken);
      eraseWords(t, messageId, taken.blocks);
      t.rewriteMessage(messageId, taken.blocks);
      words.note(t, { messageId }, threadId, taken);
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { messageId, item, threadId }, blind: true };
    },
    after(r) {
      if (r.runId !== undefined) h().port('engine').notify(r.threadId);
    },
    present: (_, { messageId, item, runId }) => ({
      ...{ messageId, item },
      ...(runId === undefined ? {} : { runId }),
    }),
  });
}

const sourceOf = ({ messageId, cardId }: VaultPutBackRequest): Source =>
  messageId === undefined ? { cardId: cardId ?? '' } : { messageId };
const spaceIn = (r: Reader, threadId: string): string =>
  String(r.prepare('SELECT space FROM threads WHERE id = ?').get([threadId])?.['space']);

/** A stored message gave a value only now, so the events that told of it before say what it says from here on. */
function eraseWords(t: Tx, messageId: string, blocks: readonly MessageBlock[]): void {
  t.rewriteEvents(messageId, (payload) => {
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return payload;
    const { message, blockIndex } = payload as { message?: { id?: string }; blockIndex?: number };
    if (message?.id === messageId) return { ...payload, message: { ...message, blocks } } as never;
    const block = blockIndex === undefined ? undefined : blocks[blockIndex];
    if (payload['messageId'] === messageId && block !== undefined && 'block' in payload)
      return { ...payload, block } as never;
    return payload;
  });
}
