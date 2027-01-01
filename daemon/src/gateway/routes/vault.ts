import type {
  CardRecord,
  MessageBlock,
  Operation,
  QuestionCard,
  VaultEdgeRequest,
  VaultForgetAnswer,
  VaultPutBackAnswer,
  VaultPutBackRequest,
  VaultSaveAnswer,
  VaultSaveRequest,
  VaultThrowAwayRequest,
  VaultUseRequest,
} from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { CallContext } from '../../ports.ts';
import { type RouteInput, mount } from '../../routes.ts';
import type { SqlDriver, Tx } from '../../store/index.ts';
import { type KeptWords } from '../../redact/kept.ts';
import { type TextRange, placesOf, settledIn, without } from '../../vault/chip.ts';
import type { Taken } from '../../vault/intake.ts';
import { tellOwnAgain, tellReplaced } from '../../vault/replaced.ts';
import {
  type Source,
  blocksWith,
  forget,
  keptIn,
  keptInBlocks,
  moved,
  mustShow,
  noteKept,
  putBack,
  readAs,
  readTake,
  sinceOf,
  sourceId,
  sourceOf,
  takeValueBack,
  useOffered,
} from '../../vault/items.ts';
import { type FileKey, fileKeyOf, openFile } from '../../vault/sealed-file.ts';
import { standsIn, textsOf } from '../../vault/source.ts';
import { strangeItems, tellUnseen } from '../../vault/unseen.ts';
import {
  inFile,
  keptInFile,
  leaveFiles,
  noteKeptInFile,
  saidBack,
  withoutItem,
  wordsBack,
} from '../../vault/files.ts';
import { isBlind } from '../accept.ts';
import type { Parts } from '../parts.ts';
import { Visibility, hidden } from '../private.ts';
import { visibleCard } from './cards.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

interface OwnMessage {
  id: string;
  threadId: string;
  blocks: MessageBlock[];
  at: number;
}
/** A message of the owner that this device sees. */
export function ownMessage(r: Reader, id: string, deviceId: string): OwnMessage {
  const row = r
    .prepare("SELECT thread_id, blocks, created_at FROM messages WHERE id = ? AND role = 'owner'")
    .get([id]);
  if (row === undefined || !new Visibility(r, deviceId).thread(String(row['thread_id'])))
    return hidden('message');
  return {
    ...{ id, threadId: String(row['thread_id']), at: Number(row['created_at']) },
    blocks: JSON.parse(String(row['blocks'])) as MessageBlock[],
  };
}
export const threadIn = (r: Reader, s: Source, deviceId: string): string =>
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
/** Whether a device brings words for each place where the item stands. A file has its own way to count them. */
function fits(r: Reader, words: readonly string[], source: Source, item: string, deviceId: string): boolean {
  if (inFile(r, sourceId(source), item) !== undefined) return words.length > 0;
  const ranges = (): TextRange[] => {
    if ('messageId' in source)
      return ownMessage(r, source.messageId, deviceId).blocks.flatMap((b) =>
        b.type === 'text' ? (b.ranges ?? []) : [],
      );
    const card = visibleCard(r, source.cardId, deviceId);
    return card.kind === 'question' ? (card.body.answerRanges ?? []) : [];
  };
  return words.length > 0 && words.length === placesOf(ranges(), item).length;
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

  /** The file on the disk follows what was put back. Done twice it changes nothing more. */
  function onDisk({ source, item }: { source: string; item: string }): void {
    const [there, said] = h().store.readTx((r) => [inFile(r, source, item), saidBack(r, { source, item })]);
    if (there !== undefined)
      h()
        .port('homeWords')
        .onDisk(there.path, (text) => wordsBack(text, there.standIn, said)?.text ?? null);
  }

  type PutBack = {
    runId?: string;
    threadId: string;
    file?: { source: string; item: string };
    item: string;
  };
  /** The owner's words, and what takes back that the redactor leaves them alone. */
  type Words = { said: string[]; unkeep: (() => void)[]; file?: { its: FileKey; data: Buffer } };
  /** Only the newer value goes: no word comes back, so nobody has to open anything. */
  const NO_WORDS: Words = { said: [], unkeep: [] };
  mount<RouteInput<VaultPutBackRequest>, PutBack>('POST /vault/items/{id}/put-back', {
    async prepare({ params, body }, c): Promise<Words> {
      const item = params['id'] ?? '';
      const source = sourceOf(body);
      if (body.valueOnly === true) return NO_WORDS;
      const { words } = body;
      const take = h().store.readTx((r) => {
        threadIn(r, source, c.deviceId);
        if (words !== undefined && !fits(r, words, source, item, c.deviceId))
          throw new XinuError('invalid_argument', 'There must be words for each place where it stands.');
        return readTake(r, item, source, words === undefined ? h().clock.now() : null);
      });
      const said = words ?? (await intake.putBack(body.clientOpId, take));
      const its = 'messageId' in source && said.length === 1 ? fileKeyOf(said[0] ?? '') : null;
      if (its !== null) {
        const sealed = Buffer.concat(await Array.fromAsync(h().port('blobs').open(its.blob)));
        return { said, unkeep: [], file: { its, data: openFile(its, sealed) } };
      }
      const back = h().store.readTx((r) => {
        const there = inFile(r, sourceId(source), item);
        return there === undefined
          ? backIn(r, source, item, said, c.deviceId)
          : keptInFile(there, h().port('homeWords').texts(r, there.path), said);
      });
      return { said, unkeep: back.map((words) => h().port('redactor').keep(words)) };
    },
    undo(prepared) {
      for (const back of (prepared as Words | undefined)?.unkeep ?? []) back();
    },
    handle(t, { params, body }, c, prepared) {
      const item = params['id'] ?? '';
      const source = sourceOf(body);
      const { said, file } = prepared as Words;
      const threadId = threadIn(t, source, c.deviceId);
      if (body.valueOnly === true) {
        const isOffered = takeValueBack(t, item, source, { audit: h().port('audit'), clock: h().clock });
        if (isOffered) tellOwnAgain(t, { source, threadId, item });
        p.devices.ownerActed(t, c.deviceId);
        return { status: 200, response: { threadId, item } };
      }
      let runId: string | null = null;
      const there = inFile(t, sourceId(source), item);
      if (there !== undefined) {
        const files = h().port('homeWords');
        // Read first: afterwards the stand-in is gone.
        noteKeptInFile(t, there, keptInFile(there, files.texts(t, there.path), said));
        const change = (text: string): string | null => wordsBack(text, there.standIn, said)?.text ?? null;
        if (!files.reword(t, there.path, c.deviceId, change))
          throw new XinuError('conflict', 'The file has changed since, so this stays in the vault.');
        putBack(t, item, source, { audit: h().port('audit'), clock: h().clock });
        withoutChip(t, visibleCard(t, there.source, c.deviceId), item, c.deviceId);
        p.devices.ownerActed(t, c.deviceId);
        return { status: 200, response: { threadId, item, file: { source: there.source, item } } };
      }
      if ('messageId' in source) {
        const { blocks } = ownMessage(t, source.messageId, c.deviceId);
        t.rewriteMessage(
          source.messageId,
          file === undefined ? blocksWith(blocks, item, said) : attachedAgain(t, blocks, item, file),
        );
        runId = t.readAgain(source.messageId);
      } else {
        const { body: answered } = answerWith(visibleCard(t, source.cardId, c.deviceId), item, said);
        t.updateCard(source.cardId, { body: answered });
      }
      noteKept(t, source, h().clock);
      putBack(t, item, source, { audit: h().port('audit'), clock: h().clock });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { threadId, item, ...(runId === null ? {} : { runId }) } };
    },
    async after(r) {
      if (r.runId !== undefined) h().port('engine').notify(r.threadId);
      const { file } = r;
      if (file !== undefined) onDisk(file);
      await h().port('vault').removed(r.item);
    },
    present: (_, { runId }): VaultPutBackAnswer & Record<string, string> =>
      runId === undefined ? {} : { runId },
  });

  /** The file as an ordinary attachment again, where its chip stands (L84a, rule 6). */
  function attachedAgain(
    t: Tx,
    blocks: readonly MessageBlock[],
    item: string,
    { its, data }: NonNullable<Words['file']>,
  ): MessageBlock[] {
    const blobs = h().port('blobs');
    return blocks.map((b) => {
      if (b.type !== 'text' || b.ranges?.some((r) => r.item === item) !== true) return b;
      const { sha256, size } = blobs.putIn(t, data, {
        ...{ mediaType: its.type, origin: 'owner' },
        labels: { spaces: [], private: false, untrusted: true, privateSources: [] },
      });
      blobs.addRef(t, sha256);
      return {
        type: 'attachment',
        blob: sha256,
        name: its.name,
        mediaType: its.type,
        size,
        inputKind: 'attached',
      };
    });
  }

  mount<RouteInput<VaultUseRequest>, { threadId: string }>('POST /vault/items/{id}/use', {
    handle(t, { params, body }, c) {
      const item = params['id'] ?? '';
      const source = sourceOf(body);
      const threadId = threadIn(t, source, c.deviceId);
      const used = useOffered(t, item, source, { audit: h().port('audit'), clock: h().clock });
      tellReplaced(t, { source, threadId, items: [used] });
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { threadId } };
    },
    present: () => ({}),
  });

  mount<RouteInput<VaultEdgeRequest>, { threadId: string }>('POST /vault/items/{id}/edge', {
    handle(t, { params, body }, c) {
      const item = params['id'] ?? '';
      const source = sourceOf(body);
      const threadId = threadIn(t, source, c.deviceId);
      readAs(t, item, source, body.reads, { audit: h().port('audit'), clock: h().clock });
      // The bot that reads the message has nothing to ask about it any more.
      if ('messageId' in source) {
        const { blocks } = ownMessage(t, source.messageId, c.deviceId);
        const next = blocks.map((b) =>
          b.type === 'text' && b.ranges !== undefined ? { ...b, ...settledIn(b.text, b.ranges, item) } : b,
        );
        t.rewriteMessage(source.messageId, next);
      } else {
        const card = visibleCard(t, source.cardId, c.deviceId);
        if (card.kind === 'question') {
          const { text, ranges } = settledIn(card.body.answer ?? '', card.body.answerRanges ?? [], item);
          t.updateCard(card.id, { body: { ...card.body, answer: text, answerRanges: ranges } });
        }
      }
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { threadId } };
    },
    present: () => ({}),
  });

  /** The item goes, and what stood for it in the files. Gives the id of the purge. */
  const forgetItem = (t: Tx, item: string, c: CallContext): string => {
    for (const { path, standIn } of leaveFiles(t, item))
      h()
        .port('homeWords')
        .reword(t, path, c.deviceId, (text) => (text.includes(standIn) ? withoutItem(text, standIn) : null));
    return forget(t, item, {
      ...{ audit: h().port('audit'), clock: h().clock },
      // Before the ledger of L34 there is no line, and the event names line 0.
      line: (id, refs) => h().optional('ledgerPort')?.purged(t, id, refs) ?? { n: 0 },
    });
  };

  mount<RouteInput<Operation>, VaultForgetAnswer & { item: string }>('POST /vault/items/{id}/forget', {
    handle(t, { params }, c) {
      const item = params['id'] ?? '';
      const seen = new Visibility(t, c.deviceId);
      mustShow(t, item, (id) => seen.thread(id));
      const backups = h().optional('backupService')?.holding(sinceOf(t, item)) ?? undefined;
      const tombstoneId = forgetItem(t, item, c);
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { tombstoneId, item, ...(backups === undefined ? {} : { backups }) } };
    },
    after({ item }) {
      intake.countForgotten();
      return h().port('vault').removed(item);
    },
    present: (_, { tombstoneId, backups }) => ({
      tombstoneId,
      ...(backups === undefined ? {} : { backups: { ...backups } }),
    }),
  });

  mount<RouteInput<VaultThrowAwayRequest>, { items: string[] }>('POST /vault/throw-away', {
    handle(t, { body }, c) {
      const items = strangeItems(t, body);
      for (const item of items) forgetItem(t, item, c);
      tellUnseen(t, h().clock.now());
      p.devices.ownerActed(t, c.deviceId);
      return { status: 200, response: { items } };
    },
    async after({ items }) {
      for (const item of items) {
        intake.countForgotten();
        await h().port('vault').removed(item);
      }
    },
    present: () => ({}),
  });

  type Saved = VaultSaveAnswer & { threadId: string };
  /** What "Save this" is about: a message that comes with it, or one that is stored. */
  function meant(
    r: Reader,
    body: VaultSaveRequest,
    c: CallContext,
  ): { threadId: string; blocks: MessageBlock[]; at?: number } {
    if (body.message !== undefined) return body.message;
    return ownMessage(r, body.messageId ?? '', c.deviceId);
  }
  /** `from`: the words that they were taken out of. */
  type Saving = { taken: Taken; from: string };
  const save = async (body: VaultSaveRequest, c: CallContext, how: object = {}): Promise<Saving> => {
    const { threadId, blocks, at } = h().store.readTx((r) => meant(r, body, c));
    const { messageId } = body;
    const stored =
      messageId === undefined || at === undefined
        ? {}
        : { stored: { source: { messageId }, at, was: textsOf(blocks).filter((text) => text !== '') } };
    const m = { threadId, blocks, op: body.clientOpId, ...stored };
    return { taken: await words.take(c, m, { ...how, whole: true }), from: JSON.stringify(blocks) };
  };
  mount<RouteInput<VaultSaveRequest>, Saved>('POST /vault/save', {
    prepare: ({ body }, c) => save(body, c),
    undo: (prepared) => words.undo((prepared as Saving | undefined)?.taken),
    again(e, { body }, c, prepared) {
      const how = words.retry(e, (prepared as Saving | undefined)?.taken);
      return how === null ? null : save(body, c, how);
    },
    handle(t, { body }, c, prepared) {
      const { taken, from } = prepared as Saving;
      const { threadId, blocks } = meant(t, body, c);
      // The reader or the model that answers has found something in it meanwhile.
      if (JSON.stringify(blocks) !== from) moved();
      const item = taken.items[0]?.item;
      if (item === undefined && blocks.some((b) => standsIn(b).length > 0))
        throw new XinuError('conflict', 'This message is already in the vault.');
      if (item === undefined)
        throw new XinuError('invalid_argument', 'There are no words in this message to save.');
      if (body.messageId === undefined) {
        const { messageId, runId } = words.accept(t, c, { threadId, clientOpId: body.clientOpId }, taken);
        return { status: 200, response: { messageId, item, runId, threadId }, blind: isBlind(taken) };
      }
      const { messageId } = body;
      words.write(t, c, spaceIn(t, threadId), taken);
      eraseWords(t, messageId, taken.blocks);
      t.rewriteMessage(messageId, taken.blocks);
      h().optional('signals')?.reworded(t, messageId);
      words.note(t, { messageId }, threadId, taken, 'owner');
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

/** The line of a file without the item that went back. With nothing left on it, it is done. */
function withoutChip(t: Tx, card: CardRecord, item: string, deviceId: string): void {
  if (card.kind !== 'notice') return;
  const chips = (card.body.chips ?? []).filter((x) => x.item !== item);
  const body = { ...card.body, chips };
  t.updateCard(card.id, chips.length > 0 ? { body } : { body, state: 'resolved', resolvedBy: deviceId });
}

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
