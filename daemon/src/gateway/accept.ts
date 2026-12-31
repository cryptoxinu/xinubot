import type { MessageBlock, VaultChip } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Host } from '../host.ts';
import type { CallContext } from '../ports.ts';
import type { OwnerMessage, SqlDriver, Tx } from '../store/index.ts';
import { AttachmentLook, newOp } from '../vault/attachments.ts';
import { standIn } from '../vault/chip.ts';
import { VAULT_FILES } from '../vault/files-switch.ts';
import type { Intake, Taken } from '../vault/intake.ts';
import { KINDS, isSecretField } from '../vault/kinds.ts';
import type { Typed } from '../vault/left-out.ts';
import {
  type SealedItem,
  type Source,
  asTold,
  isMoved,
  moved,
  noteTakes,
  writeItems,
} from '../vault/items.ts';
import { tellReplaced } from '../vault/replaced.ts';
import type { SealedFile } from '../vault/sealed-file.ts';
import { sentThings } from '../vault/sent.ts';
import { chipFits } from '../vault/visibility.ts';
import { type Looked, type Plan, isLate } from '../vault/withdraw.ts';
import type { Devices } from './devices.ts';
import { Files } from './files.ts';
import { isHeld } from './held.ts';
import type { LateWords } from './late-words.ts';
import { Visibility, hidden } from './private.ts';

type How = NonNullable<Parameters<Intake['take']>[1]>;
type Accepted = ReturnType<Tx['acceptOwnerMessage']>;

interface OwnMessage {
  threadId: string;
  op: string;
  blocks: readonly MessageBlock[];
  /** The question on a card that they answer. */
  asked?: string;
  /** They are stored already, and the owner saves them: when they were said, and how they stand there. */
  stored?: { source: Source; at: number; was: string[] };
}

/** Where a message stands among those of its thread that are on their way into the store. */
interface InLine {
  /** Those before it are stored, or never will be. */
  before: Promise<void>;
  /** The next one may go. */
  done: () => void;
}

/** The space of a thread that this device sees. */
export function spaceOf(r: Pick<SqlDriver, 'prepare'>, threadId: string, deviceId: string): string {
  const row = r.prepare('SELECT space FROM threads WHERE id = ?').get([threadId]);
  if (row === undefined || !new Visibility(r, deviceId).thread(threadId)) return hidden('thread');
  return String(row['space']);
}

/** The one way of the owner's own words into the store: through the vault's intake, on every route that takes them. */
export class OwnerWords {
  readonly #h: () => Host;
  readonly #intake: Intake;
  readonly #devices: Devices;
  readonly #late: LateWords;
  readonly #look: AttachmentLook;
  /** For each thread, when the last message that is on its way into the store is there. */
  readonly #line = new Map<string, Promise<void>>();
  readonly #places = new WeakMap<Taken, InLine>();
  /** For each one with a value, what goes out of everything else that is kept of its space. */
  readonly #plans = new WeakMap<Taken, Plan>();

  constructor(o: { host: () => Host; intake: Intake; devices: Devices; late: LateWords }) {
    this.#h = o.host;
    this.#intake = o.intake;
    this.#devices = o.devices;
    this.#late = o.late;
    this.#look = new AttachmentLook(o.host);
  }

  /** Before the transaction: takes the values out and has them sealed. */
  async take(c: CallContext, m: OwnMessage, how: How = {}): Promise<Taken> {
    const { threadId, stored, ...given } = m;
    const [space, isInQuestion] = this.#h().store.readTx((r) => [
      spaceOf(r, threadId, c.deviceId),
      isHeld(r, c.deviceId),
    ]);
    const { source = null, at = Infinity, was = [] } = stored ?? {};
    const whose = { threadId, space, source, since: at, was };
    let looked: Looked | undefined;
    let taken: Taken | undefined;
    try {
      taken = await this.#intake.take(
        {
          ...{ ...given, space, isInQuestion, thread: threadId, ...(source === null ? {} : { source }) },
          found: async (values) => {
            looked = await this.#late.look(whose, values);
          },
        },
        how,
      );
      if (looked !== undefined) this.#plans.set(taken, await this.#late.plan(whose, looked, taken));
      // Of a device in question nothing is taken out, as nothing could take that back.
      if (VAULT_FILES.open && stored === undefined && !isInQuestion) await this.#files(whose, taken);
      return taken;
    } catch (e) {
      looked?.release();
      await this.#unseal(taken);
      throw e;
    }
  }

  /** What was sealed for a message that is not stored: of its words, and of each of its files. */
  async #unseal(taken: Taken | undefined): Promise<void> {
    await this.#intake.undo(taken);
    for (const f of taken?.files ?? []) await this.#intake.undo(f.taken);
  }

  /** The files of a message, looked at before anything of it is stored. One with a secret in it goes into the vault. */
  async #files({ space, threadId }: { space: string; threadId: string }, taken: Taken): Promise<void> {
    const looks = taken.blocks.flatMap((b, at) =>
      b.type === 'attachment' ? [this.#look.look(b).then((thing) => ({ at, blob: b.blob, thing }))] : [],
    );
    for (const { at, blob, thing } of await Promise.all(looks)) {
      if (thing === null) continue;
      const input = { space, thread: threadId, op: newOp() };
      const its = await this.#intake.takeTyped(input, thing.typed, { file: thing.file, isAttached: true });
      (taken.files ??= []).push({ at, blob, taken: its });
    }
  }

  /** The same for the fields of a form, which stood in no message. `file`: a scan that the owner keeps with them. */
  takeTyped(
    o: { space: string; threadId: string; op: string },
    typed: Typed,
    file?: SealedFile,
  ): Promise<Taken> {
    const input = { space: o.space, thread: o.threadId, op: o.op };
    return this.#intake.takeTyped(input, typed, file === undefined ? undefined : { file, isAttached: false });
  }

  /** The same for what somebody else sent. Null: nothing in it is a secret that lasts. */
  async takeSent(
    o: { space: string; threadId: string; op: string },
    { text, sender }: { text: string; sender: string },
  ): Promise<Taken | null> {
    const found = sentThings(text, sender);
    if (found.things.length === 0) return null;
    return this.#intake.takeSent({ space: o.space, thread: o.threadId, op: o.op }, found);
  }

  /**
   * The same for what stood on a photo that goes out of its message (R-705). `read`: what was written down of the photo,
   * which goes out of the conversation as a whole with the values that it holds.
   */
  async takeOffPhoto(
    o: {
      space: string;
      threadId: string;
      op: string;
      messageId: string;
      at: number;
      read: readonly string[];
    },
    typed: Typed,
    file?: SealedFile,
  ): Promise<Taken> {
    const { space, threadId, messageId, at, read } = o;
    const secret = typed.fields.filter((f) => isSecretField(typed.kind, f.name)).map((f) => f.value);
    const title = typed.title === '' ? KINDS[typed.kind].title : typed.title;
    // The longest first: a value is a part of the text in which it stands.
    const all = [...new Set([...read, ...secret])].sort((a, b) => b.length - a.length);
    const whose = { threadId, space, source: { messageId }, since: at, was: [] };
    const looked = await this.#late.look(
      whose,
      all.map((words) => ({ words, title })),
    );
    let taken: Taken | undefined;
    try {
      taken = await this.takeTyped(o, typed, file);
      const [its] = taken.items;
      if (its === undefined) throw new XinuError('tool_failed', 'nothing was kept');
      const standIn = `[vault: ${title}]`;
      taken = { ...taken, values: all.map((words) => ({ words, title, item: its.item, standIn })) };
      this.#plans.set(taken, await this.#late.plan(whose, looked, taken));
      return taken;
    } catch (e) {
      looked.release();
      await this.#intake.undo(taken);
      throw e;
    }
  }
  /** With what was taken off a photo, after its message says so. The photo is gone, so nothing can be put back. */
  notePhoto(t: Tx, messageId: string, taken: Taken): void {
    const plan = this.#plans.get(taken);
    if (plan !== undefined) this.#late.carryOut(t, plan, { messageId }, taken, 'owner');
  }

  /**
   * The same for a message, so that those of one thread are stored in the order in which they came, whichever device
   * they are from: one may wait two seconds for the reader and the next one not at all. Both are read at the same time.
   */
  async takeInOrder(c: CallContext, m: OwnMessage, how?: How, last?: Taken): Promise<Taken> {
    // One that is read once more keeps its place.
    const place = last === undefined ? this.#inLine(m.threadId) : this.#places.get(last);
    try {
      const [taken] = await Promise.all([this.take(c, m, how), place?.before]);
      if (place !== undefined) this.#places.set(taken, place);
      return taken;
    } catch (e) {
      place?.done();
      throw e;
    }
  }
  #inLine(threadId: string): InLine {
    const before = this.#line.get(threadId) ?? Promise.resolve();
    const { promise: stored, resolve } = Promise.withResolvers<void>();
    this.#line.set(threadId, stored);
    // Also one that fails lets nobody past those that came before it.
    const done = (): void => {
      void before.then(() => {
        if (this.#line.get(threadId) === stored) this.#line.delete(threadId);
        resolve();
      });
    };
    return { before, done };
  }

  /** Each message that was taken ends here or in `accept`. `e`: why, when it may be tried once more. */
  async undo(taken: Taken | undefined, e?: unknown): Promise<void> {
    if (taken === undefined) return;
    const place = this.#places.get(taken);
    if (e === undefined || this.retry(e, taken) === null) place?.done();
    this.#plans.get(taken)?.release();
    try {
      await this.#unseal(taken);
    } catch (e) {
      place?.done();
      throw e;
    }
  }

  /** What to do better in the next try: with what the redactor named, or with the vault as it is now. */
  retry(e: unknown, last: Taken | undefined): How | null {
    // What the reader has said of these words it need not say again.
    const look = last?.look === undefined ? {} : { look: last.look };
    if (e instanceof XinuError && e.code === 'intake_missed') return { net: true, ...look };
    // What the net found once it finds in every later try.
    return isMoved(e) || isLate(e) ? { net: last?.net ?? false, ...look } : null;
  }

  /** Checks what the message names, then stores it with its items (rule 33 of the gateway, rule 2 of the vault). */
  accept(
    t: Tx,
    c: CallContext,
    m: Omit<OwnerMessage, 'blocks' | 'chips' | 'deviceId'>,
    taken: Taken,
  ): Accepted {
    const { store, clock } = this.#h();
    const space = spaceOf(t, m.threadId, c.deviceId);
    const files = new Files({ store, r: t, deviceId: c.deviceId, now: clock.now() });
    for (const b of taken.blocks)
      if (b.type === 'attachment' && !files.mayName(b.blob, m.threadId)) hidden('file');
    // A word that stops a run is heard whatever has become of the bot.
    if (m.stops === undefined) this.#requireBot(t, m.threadId);
    // The event is a permanent copy. A private chip goes separately in the scoped vault.saved event.
    const sealed = this.#sealFiles(t, c, space, taken);
    const chips = [...this.write(t, c, space, taken), ...sealed.chips].filter((chip) =>
      chipFits(t, chip.item, m.threadId),
    );
    const accepted = t.acceptOwnerMessage({ ...m, deviceId: c.deviceId, blocks: sealed.blocks, chips });
    this.note(t, { messageId: accepted.messageId }, m.threadId, taken);
    noteTakes(t, {
      ...{ source: { messageId: accepted.messageId }, threadId: m.threadId },
      items: sealed.items,
      clock,
    });
    // Whoever waits for this one goes on after the transaction, as that ends in the same turn.
    this.#places.get(taken)?.done();
    this.#devices.ownerActed(t, c.deviceId);
    return accepted;
  }

  /** Each file that goes into the vault, with its chip where it stood. The bytes in the clear go with the same commit. */
  #sealFiles(
    t: Tx,
    c: CallContext,
    space: string,
    { blocks, files = [] }: Taken,
  ): { blocks: MessageBlock[]; items: SealedItem[]; chips: VaultChip[] } {
    const out = { blocks: [...blocks], items: [] as SealedItem[], chips: [] as VaultChip[] };
    for (const { at, blob, taken } of files) {
      const [its] = this.write(t, c, space, taken);
      const [item] = taken.items;
      if (its === undefined || item === undefined) throw new XinuError('tool_failed', 'nothing was kept');
      const text = standIn(its.kind, its.title, its.hint);
      const range = { start: 0, end: text.length, kind: 'vault' as const, item: its.item };
      out.blocks[at] = { type: 'text', text, inputKind: 'typed', ranges: [range] };
      out.items.push({ ...item, at: { blockIndex: at, range } });
      out.chips.push(its);
      this.#h().port('blobs').dropUnused(t, blob);
    }
    return out;
  }

  /** A bot that was put away or removed begins nothing new. */
  #requireBot(t: Tx, threadId: string): void {
    const row = t.prepare('SELECT bot, space FROM threads WHERE id = ?').get([threadId]);
    if (row !== undefined) this.#h().optional('roster')?.require(t, String(row['bot']), String(row['space']));
  }

  write(
    t: Tx,
    { deviceId }: Pick<CallContext, 'deviceId'>,
    space: string,
    { items, stamp, isStill, threadId }: Taken,
  ): ReturnType<typeof writeItems> {
    const { clock } = this.#h();
    // The owner has said a value somewhere else meanwhile, so that is to be sealed as well.
    if (!isStill(t)) moved();
    const heldBy = isHeld(t, deviceId) ? deviceId : undefined;
    const [audit, blobs] = [this.#h().port('audit'), this.#h().port('blobs')];
    return writeItems(t, { space, items, stamp, heldBy, threadId, clock, audit, blobs });
  }
  /** With what was taken, after it is stored. A reader that is not done is waited for from here on. */
  note(t: Tx, source: Source, threadId: string, taken: Taken, by: 'intake' | 'owner' = 'intake'): void {
    noteTakes(t, { source, threadId, items: taken.items, clock: this.#h().clock });
    const plan = this.#plans.get(taken);
    if (plan !== undefined) this.#late.carryOut(t, plan, source, taken, by);
    tellReplaced(t, { source, threadId, items: asTold(t, taken.items) });
    this.#late.follow(source, taken);
  }
}

/** Whether the request held something that no digest may be kept of. */
export const isBlind = ({ items, codes, renamed, files = [] }: Taken): boolean =>
  items.length > 0 || codes > 0 || renamed || files.length > 0;
