import type { CanSend, JsonObject, MailFrom, MailTarget, Receipt, SendTarget } from '@xinu/proto';
import { findRow, mustBeSignIn, rootOf, signInOf, stateOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import type { Reader } from '../../engine/rows.ts';
import { type Action, EffectNotApplied } from '../../engine/types.ts';
import { Quoted, XinuError } from '../../errors.ts';
import { typeByEnding } from '../../find/kinds.ts';
import type { Logger } from '../../log.ts';
import { type Sender, bytesOf, filesOf } from '../../outbound/senders.ts';
import type { Clock } from '../../ports.ts';
import { sameJson } from '../../policy/case.ts';
import type { BlobStore, Store } from '../../store/index.ts';
import { asSent, fileNameAsSent } from './as-sent.ts';
import { reportRefusal } from '../more/failure.ts';
import { type DraftPlaces, fileDraft } from './file-draft.ts';
import { enteredIn } from './imap/index.ts';
import { configOf, fromIn, mailRow, reasonIn } from './index.ts';
import { type Letter, type LetterFile, bytesOut, markOf, mustBeAddress, writtenOut } from './letter.ts';
import { wayOut } from './post/smtp.ts';
import { type Poster, type Taken, beforeIt } from './post/types.ts';
import { isOn } from './switches.ts';
import type { MailBackend } from './types.ts';
import { noteAddress } from './whose.ts';
import { insideQuotes } from '../../policy/outside-name.ts';

// What becomes of a mail that the owner has approved (rules 26 to 30): written out of the action and of nothing else, handed
// over once, and found again by its own mark alone.

export interface SendParts {
  clock: Clock;
  store: () => Store;
  connections: () => Pick<Connections, 'use' | 'reportFailure'>;
  backends: Readonly<Record<MailBackend['id'], Pick<MailBackend, 'linked' | 'profile' | 'sentBy'>>>;
  posters: Readonly<Record<MailBackend['id'], Poster>>;
  blobs: () => Pick<BlobStore, 'open'>;
  /** Puts the copy where a server that keeps none by itself has what was sent. */
  file: (c: Credentials, raw: Buffer) => Promise<boolean>;
  log: () => Logger;
}

/** The clocks of a service and of this Mac differ by less. */
const CLOCKS_MS = 5 * 60_000;
/** When it is looked whether the server has filed a copy of its own. A slow one gets the time to. */
const LOOK_AFTER_MS = [5_000, 25_000];

/** Files of the vault that go with it. */
const heldIn = (a: Action): LetterFile[] =>
  filesOf(a).map(({ name, data }) => ({ name: fileNameAsSent(name), mediaType: typeByEnding(name), data }));

/** Whether the owner has allowed it with one tap (rule 21). A mail server of its own knows no such right. */
export const maySend = (a: Account): boolean =>
  configOf(a).backend === 'imap' || stateOf(a).use === 'read_write';

export class MailSender implements Sender {
  readonly #p: SendParts;
  readonly #stop = new AbortController();
  readonly #filing = new Set<Promise<void>>();

  constructor(p: SendParts) {
    this.#p = p;
  }

  /** Same sign-in, bytes and reply headers as a send. No poster or sending switch is involved. */
  async saveDraft(
    places: DraftPlaces,
    row: Account,
    signIn: string,
    target: MailTarget,
    body: Pick<Letter, 'key' | 'text'>,
    signal: AbortSignal,
    current: () => void,
  ): Promise<void> {
    const backend = configOf(row).backend;
    await this.#p
      .connections()
      .use(
        row.id,
        row.space,
        async (c, s) => {
          const check = (): void => {
            s.throwIfAborted();
            current();
            this.#p.store().readTx((r) => mustBeSignIn(r, mailRow(r, row.id, row.space), signIn));
          };
          const letter = await beforeIt(() =>
            this.#letter(c, { row, signIn }, target, { ...body, files: [] }),
          );
          check();
          await fileDraft(places, backend, c, letter, target.replyTo, s, check);
        },
        signal,
        signIn,
      )
      .catch((error: unknown) =>
        reportRefusal(this.#p.store(), this.#p.connections(), row.id, signIn, error),
      );
  }

  /** Submits the mail once. Whose yes it has was judged before, and no mail service asks for that. */
  async send(a: Action, key: string, _: unknown, signal: AbortSignal): Promise<Receipt> {
    const { clock } = this.#p;
    const text = await beforeIt(() => bytesOf(a));
    const { row, slot, binding, signIn } = await beforeIt(() => this.#rowOf(a));
    const backend = configOf(row).backend;
    const got: { letter?: Letter; taken?: Taken } = {};
    let isHanded = false;
    try {
      await this.#p.connections().use(
        ...([row.id, row.space] as const),
        async (c, s) => {
          const target = a.target as unknown as MailTarget;
          const letter = await beforeIt(() =>
            this.#letter(c, { row, signIn }, target, { key, text, files: heldIn(a) }),
          );
          got.letter = letter;
          // Whatever was approved and looked at before: the last word is the owner's switch, and that it is still the sign-in
          // that was asked from whom it goes. The poster asks it once more.
          const mayGo = (): void => this.#mayGo(row.id, signIn);
          await beforeIt(mayGo);
          // The poster says by itself what is proof that nothing went.
          isHanded = true;
          const threadId = target.replyTo?.threadId;
          got.taken = await this.#p.posters[backend].post(
            c,
            { letter, mayGo, ...(threadId === undefined ? {} : { threadId }) },
            s,
          );
        },
        ...([signal, signIn] as const),
      );
    } catch (e) {
      // It was taken, and only the account was paused with the last byte.
      if (got.taken === undefined) {
        const reason = reasonIn(e) ?? (e instanceof Error ? reasonIn(e.cause) : null);
        if (reason !== null) this.#p.connections().reportFailure(row.id, reason, undefined, slot);
        if (isHanded || e instanceof EffectNotApplied) throw e;
        throw Object.assign(new EffectNotApplied('the account cannot be used now'), { cause: e });
      }
    }
    if (backend === 'imap' && got.letter !== undefined) this.#fileLater(row, binding, got.letter);
    const { messageId, threadId } = got.taken ?? {};
    const ref: JsonObject = {
      ...(messageId === undefined ? {} : { providerMessageId: messageId }),
      ...(threadId === undefined ? {} : { providerThreadId: threadId }),
    };
    return { level: 'submitted', ref, at: clock.now() };
  }

  /** What the provider holds as sent with the mark of this very send. Null is no proof that it did not go. */
  async readBack(a: Action): Promise<Receipt | null> {
    if (a.idempotencyKey === undefined) return null;
    const { row, binding } = this.#rowOf(a);
    // While the owner has paused it nothing is asked there; what was sent then waits for them (rule 29).
    if (this.#isStopped(row.id)) return null;
    const mark = markOf(a.idempotencyKey);
    const found = await this.#p
      .connections()
      .use(
        ...([row.id, row.space] as const),
        (c) => this.#p.backends[configOf(row).backend].sentBy(c, mark, a.createdAt - CLOCKS_MS),
        ...([this.#stop.signal, binding] as const),
      );
    if (found === null) return null;
    const ref = { providerMessageId: found.id, providerThreadId: found.threadId };
    return { level: 'read_back', ref, at: this.#p.clock.now() };
  }

  async canSend(target: SendTarget, text?: Uint8Array): Promise<CanSend> {
    const { row, on } = this.#p.store().readTx((r) => {
      const a = mailRow(r, target.account);
      return { row: a, on: isOn(r, a.id, 'sends') };
    });
    if (!maySend(row)) return 'out_of_scope';
    if (!on) return 'switched_off';
    const { backend } = configOf(row);
    // Once the owner has said yes it is too late to say so.
    if (target.channel === 'mail') {
      const mail = this.#sized(asSent(target));
      for (const reader of [...mail.to, ...mail.cc, ...mail.bcc]) mustBeAddress(reader);
      if (this.#p.posters[backend].takes?.(bytesOut(mail, text)) === false) return 'too_large';
    }
    if (backend !== 'imap') return 'ok';
    const host = await this.#p
      .connections()
      .use(row.id, row.space, (c) => Promise.resolve(enteredIn(c).host));
    return wayOut(host) === null ? 'unsupported' : 'ok';
  }

  /** With the sizes that the store knows, whatever the target says of them. A file that is gone cannot go. */
  #sized(target: MailTarget): MailTarget {
    return this.#p.store().readTx((r) => {
      const known = r.prepare('SELECT size FROM blobs WHERE sha256 = ?');
      const attachments = target.attachments.map((f) => {
        const row = known.get([f.sha256]);
        // The name is for the owner alone: a stranger can have chosen it, and the owner has deleted the file.
        if (row === undefined)
          throw new Quoted(
            new XinuError('not_found', `the file “${insideQuotes(f.name)}” is not here any more`),
          );
        return { ...f, size: Number(row['size']) };
      });
      return { ...target, attachments };
    });
  }

  /** As it would leave now: from whom, and with readers, a subject and names in which nothing is changed any more (R-627). */
  async liveTarget(target: SendTarget): Promise<SendTarget> {
    if (target.channel !== 'mail') return target;
    const { row, signIn } = this.#p.store().readTx((r) => {
      const a = mailRow(r, target.account);
      return { row: a, signIn: signInOf(r, a) };
    });
    const from = await this.#p
      .connections()
      .use(
        ...([row.id, row.space] as const),
        (c) => this.#fromOf(c, { row, signIn }),
        ...([this.#stop.signal, signIn] as const),
      );
    return asSent({ ...target, from });
  }

  #rowOf(a: Action): { row: Account; slot: number; binding: number; signIn: string } {
    return this.#p.store().readTx((r) => {
      const row = mailRow(r, a.account ?? '', a.space);
      if (row.binding !== a.binding)
        throw new XinuError('superseded', 'somebody else may have signed in since');
      const root = rootOf(r, row);
      return { row, slot: stateOf(root).inForce, binding: root.binding, signIn: signInOf(r, row) };
    });
  }
  mayLeave(r: Reader, a: Pick<Action, 'account'>): void {
    if (!isOn(r, a.account ?? '', 'sends'))
      throw new XinuError('policy_blocked', 'sending is switched off for this account');
  }
  #mayGo(account: string, signIn: string): void {
    this.#p.store().readTx((r) => {
      mustBeSignIn(r, mailRow(r, account), signIn);
      this.mayLeave(r, { account });
    });
  }
  #isStopped(id: string): boolean {
    return this.#p.store().readTx((r) => {
      const a = findRow(r, id);
      if (a === null) return true;
      return [a, rootOf(r, a)].some((x) => x.paused || x.state === 'removing');
    });
  }

  async #letter(
    c: Credentials,
    of: { row: Account; signIn: string },
    target: MailTarget,
    { key, text, files: held }: Pick<Letter, 'key' | 'text' | 'files'>,
  ): Promise<Letter> {
    const { backend } = configOf(of.row);
    const from = await this.#fromOf(c, of);
    if (target.from === undefined || !sameJson(target.from, from))
      throw new XinuError('approval_mismatch', 'it would go from another address than was approved');
    const { to, cc, bcc, subject, replyTo } = target;
    // Its own lines are read again, as a target holds only the name that the provider has for the answered mail.
    const answered =
      replyTo === undefined ? null : await this.#p.backends[backend].linked(c, replyTo.messageId);
    const files: LetterFile[] = [...held];
    for (const f of target.attachments) files.push(await this.#fileOf(f));
    return {
      from: { address: from.address, name: from.name ?? null },
      ...{ to, cc, bcc, subject },
      ...{ key, at: this.#p.clock.now(), text, files },
      // A mail without an id can be answered, and the answer then names none.
      ...(answered === null || answered.id === null
        ? {}
        : { answers: { id: answered.id, references: answered.references } }),
    };
  }
  /**
   * Whose mail it is, as the service says it now to the very credentials that send. Our own note of it is not asked: the owner
   * can have chosen another address or name there under the same sign-in, and the note would only agree with itself. What it
   * says is noted, so that another address ends what was switched on for the one of before, whoever finds it out.
   */
  async #fromOf(c: Credentials, { row, signIn }: { row: Account; signIn: string }): Promise<MailFrom> {
    const profile = await this.#p.backends[configOf(row).backend].profile(c);
    const from = fromIn(profile);
    // Said to a sign-in that is over, it says nothing of the one that would send.
    if (!noteAddress(this.#p, row.id, profile, signIn))
      throw new XinuError('superseded', 'it was signed in again since');
    return from;
  }
  /** The bytes that were approved: the store checks them against their digest before it gives the first. */
  async #fileOf({ name, sha256, size }: MailTarget['attachments'][number]): Promise<LetterFile> {
    const parts: Uint8Array[] = [];
    for await (const part of this.#p.blobs().open(sha256)) parts.push(part);
    const data = Buffer.concat(parts);
    if (size !== undefined && data.length !== size)
      throw new XinuError('approval_mismatch', 'this file is not the one that was approved');
    // By the name, which was approved. What else is known of the file was not on the card.
    return { name, mediaType: typeByEnding(name), data };
  }

  /**
   * A copy among what was sent, for a server that keeps none by itself (rule 28). It is no part of the send: the mail is with
   * its readers by now, so it is done beside it, and when it fails the owner has only one copy less.
   */
  #fileLater(row: Account, binding: number, letter: Letter): void {
    const work = this.#file(row, binding, letter)
      .catch((e: unknown) => {
        if (!this.#stop.signal.aborted) this.#p.log().error('mail.file_sent', e, { account: row.id });
      })
      .finally(() => this.#filing.delete(work));
    this.#filing.add(work);
  }
  /** `binding`: whose the mailbox was at the send. Somebody else who has signed in since gets no copy of it. */
  async #file(row: Account, binding: number, letter: Letter): Promise<void> {
    const mark = markOf(letter.key);
    const { signal } = this.#stop;
    const use = <T>(fn: (c: Credentials) => Promise<T>): Promise<T> =>
      this.#p.connections().use(row.id, row.space, fn, signal, binding);
    let waited = 0;
    for (const at of LOOK_AFTER_MS) {
      await this.#pause(at - waited);
      waited = at;
      const there = await use((c) => this.#p.backends.imap.sentBy(c, mark, letter.at - CLOCKS_MS));
      if (there !== null) return;
    }
    // Who got it unseen stands in the copy of the owner alone.
    await use((c) => this.#p.file(c, writtenOut(letter)));
  }
  #pause(ms: number): Promise<void> {
    const { signal } = this.#stop;
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timer.cancel();
        reject(new XinuError('tool_failed', 'it was stopped'));
      };
      const timer = this.#p.clock.setTimer(ms, () => {
        signal.removeEventListener('abort', end);
        resolve();
      });
      if (signal.aborted) end();
      else signal.addEventListener('abort', end, { once: true });
    });
  }
  /** Ends what is still at work beside a send. */
  async stop(): Promise<void> {
    this.#stop.abort();
    await Promise.allSettled(this.#filing);
  }
}
