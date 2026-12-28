import type { Connections } from '../../../connections/service.ts';
import type { Account, Credentials } from '../../../connections/types.ts';
import { EffectNotApplied } from '../../../engine/types.ts';
import { Unlogged, XinuError } from '../../../errors.ts';
import { type MailConnector, type Under, configOf, reasonIn } from '../index.ts';
import type { Imap } from '../imap/index.ts';
import { maySend } from '../send.ts';
import type { MailBackend, MailRef, Standing } from '../types.ts';
import { type Changer, type LabelChange, type LabelPlan, type Moved, holds, isSame } from './types.ts';

export type { LabelChange } from './types.ts';

export interface ChangeParts {
  mail: MailConnector;
  connections: () => Pick<Connections, 'reportFailure'>;
  changers: Readonly<Record<MailBackend['id'], Changer>>;
}
/** `null`: it was not in the inbox, so nothing was moved. */
export type Archived = Moved | null;

/** It has mailboxes and no labels. A mail that is moved gets another id there. */
export const imapChanger = (imap: Pick<Imap, 'moveTo'>): Changer => ({
  ...{ label: null, isTaken: () => false },
  // EXPUNGE and VANISHED only describe the source mailbox.
  async move(c, id, to) {
    const moved = await imap.moveTo(c, id, to);
    return { id: moved, isSeen: moved !== null };
  },
});

/**
 * Labels and the archive (rule 31): one mail at a time, named by its whole ref, and nothing else of a mailbox. Nothing here
 * deletes a mail, and what a mail says has no part in it.
 */
export class MailChanges {
  readonly #p: ChangeParts;

  constructor(p: ChangeParts) {
    this.#p = p;
  }
  #changer(a: Account): Changer {
    return this.#p.changers[configOf(a).backend];
  }

  hasLabels(a: Account): boolean {
    return this.#changer(a).label !== null;
  }
  /** Whether the owner has allowed it. When not, their connection asks them, and what only reads goes on (rule 21). */
  isAllowed(a: Account): boolean {
    if (maySend(a)) return true;
    this.#p.connections().reportFailure(a.id, 'more_access_needed');
    return false;
  }
  /** Throws for what is no change of labels. */
  check(a: Account, { add, remove }: LabelChange): void {
    const refuse = (message: string): never => {
      throw new XinuError('invalid_argument', message);
    };
    if (add.length + remove.length === 0) refuse('name a label to add or to remove');
    for (const name of [...add, ...remove]) {
      if (name.trim() !== name || name === '') refuse('a label begins and ends with no space');
      if (this.#changer(a).isTaken(name))
        throw new Unlogged(
          'invalid_argument',
          `${name} is no label of the owner but one of the service itself`,
        );
    }
    if (add.some((name) => holds(remove, name))) refuse('one label cannot be both added and removed');
  }

  /** How it stands. An id that this account does not hold in this thread is not there. */
  async standing(a: Account, ref: Pick<MailRef, 'threadId' | 'messageId'>, o?: Under): Promise<Standing> {
    const s = await this.#p.mail.at(a, (b, c) => b.standing(c, ref.messageId), o);
    if (s.threadId !== ref.threadId || s.draft)
      throw new XinuError('not_found', 'there is no such mail in this account');
    return s;
  }

  /** What it has really changed. A label that is there is not set again. `isSeen`: the labels are known to be so now. */
  async label(
    ...[a, id, was, wanted, rememberCreated, o]: [
      Account,
      string,
      Standing,
      LabelChange,
      LabelPlan['rememberCreated'],
      Under?,
    ]
  ): Promise<LabelChange & { isSeen: boolean }> {
    const once = (all: readonly string[]): string[] =>
      all.filter((x, i) => all.findIndex((y) => isSame(x, y)) === i);
    const { labels } = was;
    if (labels === null) throw new EffectNotApplied('the mail service did not show the labels');
    const change = {
      add: once(wanted.add.filter((name) => !holds(labels, name))),
      remove: once(wanted.remove.filter((name) => holds(labels, name))),
    };
    const { label } = this.#changer(a);
    if (label === null) throw new EffectNotApplied('this mailbox has no labels');
    if (change.add.length + change.remove.length === 0) return { ...change, isSeen: true };
    const plan = { ...change, wanted, rememberCreated };
    return { ...change, isSeen: await this.#change(a, (c) => label(c, id, { ...was, labels }, plan), o) };
  }
  /** Only out of the inbox: what the owner has put into another folder, or thrown away, stays where it is. */
  async archive(a: Account, id: string, was: Standing, o?: Under): Promise<Archived> {
    if (was.place !== 'inbox') return null;
    return this.#change(a, (c) => this.#changer(a).move(c, id, 'archive', was.folders?.archive), o);
  }
  /** With a move already in flight, only read. A stale folder is no refusal. */
  async putBack(
    a: Account,
    id: string,
    o: Under & { beforeMove?: (() => void) | null } = {},
  ): Promise<'back' | 'left'> {
    const read = () => this.#p.mail.at(a, (b, c) => b.standing(c, id), o);
    const unknown = () => new XinuError('outcome_unknown', 'the inbox has not been confirmed');
    if (o.beforeMove === null) {
      if ((await read()).place !== 'inbox') throw unknown();
      return 'back';
    }
    let was: Standing;
    try {
      was = await read();
    } catch (e) {
      if (e instanceof XinuError && e.code === 'not_found') return 'left';
      throw e;
    }
    if (was.place === 'archive') {
      const { beforeMove } = o;
      const { isSeen } = await this.#change(
        a,
        (c) => {
          beforeMove?.();
          return this.#changer(a).move(c, id, 'inbox', was.folders?.inbox);
        },
        o,
      );
      if (!isSeen && (await read()).place !== 'inbox') throw unknown();
    }
    return was.place === 'elsewhere' ? 'left' : 'back';
  }

  /** What was done is done, also when the account was paused with the last byte of the answer. */
  async #change<T>(a: Account, work: (c: Credentials) => Promise<T>, o?: Under): Promise<T> {
    const done: { is?: { got: T } } = {};
    try {
      return await this.#p.mail.at(
        a,
        async (_, c) => {
          const got = await work(c);
          done.is = { got };
          return got;
        },
        o,
      );
    } catch (e) {
      if (done.is !== undefined) return done.is.got;
      const reason = e instanceof EffectNotApplied ? reasonIn(e.cause) : null;
      if (reason !== null) this.#p.connections().reportFailure(a.id, reason);
      throw e;
    }
  }
}
