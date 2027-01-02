import type { MailFrom } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { findRow, signInOf } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { AccountWork, type Under, type WorkParts, accountsOf } from '../shared/account-work.ts';
import { parseHandle } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { ownersOf } from './bots-own.ts';
import { lineOf } from './headers.ts';
import { messageOf, summaryOf, withinThread } from './message.ts';
import type {
  Filed,
  Head,
  MailBackend,
  MailConfig,
  MailMessage,
  MailQuery,
  MailRef,
  MailSummary,
  MailThreadRef,
  Profile,
  Whole,
} from './types.ts';

export type * from './types.ts';
export { type Under, WasStopped, needsOwner, reasonIn } from '../shared/account-work.ts';

export interface MailParts extends WorkParts {
  backends: Readonly<Record<MailBackend['id'], MailBackend>>;
  mask: MaskSecrets;
}

/** Of one save (rule 17). */
export const MOST_FILES = 10;
export const MOST_FILE_BYTES = 20 * 1024 * 1024;

export const configOf = (a: Pick<Account, 'config'>): MailConfig => a.config as unknown as MailConfig;
/** The addresses of the owner in this account. */
export const ownOf = (a: Pick<Account, 'config'>): string[] => {
  const { address, ownAddresses = [] } = configOf(a);
  return [...new Set([...(address === undefined ? [] : [address]), ...ownAddresses])];
};
/** The addresses of the owner in the one form in which code compares them (rule 7). */
export function ownIn({ address, own, name = '' }: Profile): {
  address: string;
  ownAddresses: string[];
  name: string;
} {
  const form = (s: string): string | null => parseHandle('email', s)?.value ?? null;
  return {
    address: form(address) ?? address,
    ownAddresses: [...new Set(own.flatMap((s) => form(s) ?? []))].slice(0, 200),
    name: lineOf(name, 200),
  };
}
/**
 * From whom a mail of this account goes, as its row says it. What the row holds was read under one sign-in, and beside it.
 * When there has been another one since, or nobody wrote down under which, it may be the address of somebody else: null.
 */
export function notedFrom(r: Reader, a: Account): MailFrom | null {
  const { address = '', name = '', readUnder } = configOf(a);
  return address === '' || readUnder !== signInOf(r, a) ? null : named(address, name);
}
/** The same as the service says it now. */
export function fromIn(profile: Profile): MailFrom {
  const { address, name } = ownIn(profile);
  if (address === '') throw new XinuError('needs_sign_in', 'nobody knows the address of this account');
  return named(address, name);
}
const named = (address: string, name: string): MailFrom => ({ address, ...(name === '' ? {} : { name }) });
const BACKENDS: readonly string[] = ['gmail', 'graph', 'imap'] satisfies MailBackend['id'][];
/** A row of mail that somebody here can read. */
export const isMail = (a: Account): boolean => a.kind === 'mail' && BACKENDS.includes(configOf(a).backend);
export function mailRow(r: Reader, id: string, space?: string): Account {
  const a = findRow(r, id);
  // Whether another space has it is not told, nor whether it is something else than mail.
  if (a === null || !isMail(a) || (space !== undefined && a.space !== space))
    throw new XinuError('not_found', 'there is no such mail account in this space');
  return a;
}

export interface FoundFile {
  ref: MailThreadRef;
  id: string;
  name: string;
  mediaType: string;
  size: number;
  /** Of the mail in which it lies. */
  date: number;
  from: string;
  to: string[];
  subject: string;
  sent: boolean;
}

/**
 * Reads the mail accounts of the owner. It has no way to change anything there: not a send, not a draft, not a mark that a
 * mail was read. L20b adds what writes, in files of its own.
 */
export class MailConnector {
  readonly kind = 'mail';
  readonly #p: MailParts;
  readonly #work: AccountWork;

  constructor(p: MailParts) {
    [this.#p, this.#work] = [p, new AccountWork(p)];
  }

  /** The accounts of a space, as they are now. */
  accounts(space: string): Account[] {
    return this.#p.store().readTx((r) => accountsOf(r, 'mail', space).filter(isMail));
  }

  /** The same without those that are the own address of a bot: what is in there is nobody's mail of theirs. */
  ownersAccounts(space: string): Account[] {
    return this.#p.store().readTx((r) => ownersOf(r, accountsOf(r, 'mail', space).filter(isMail)));
  }

  /** From whom a mail of this account goes. */
  async from(a: Account): Promise<MailFrom> {
    return this.#p.store().readTx((r) => notedFrom(r, a)) ?? fromIn(await this.at(a, (b, c) => b.profile(c)));
  }

  /** One piece of work with the credentials of one account. */
  at<T>(a: Account, work: (b: MailBackend, c: Credentials) => Promise<T>, o: Under = {}): Promise<T> {
    const backend = this.#p.backends[configOf(a).backend];
    return this.#work.at(a, (c) => work(backend, c), o);
  }

  async search(a: Account, q: MailQuery, limit: number, o?: Under): Promise<MailSummary[]> {
    const heads = await this.at(a, (b, c) => b.search(c, q, limit), o);
    return heads.map((h) => this.summary(a, h));
  }
  async read(a: Account, ref: MailRef, o?: Under): Promise<MailMessage> {
    return this.message(a, await this.whole(a, ref, o));
  }
  async thread(a: Account, ref: MailRef, limit: number, o?: Under): Promise<MailMessage[]> {
    const all = await this.wholeThread(a, ref, limit, o);
    return withinThread(all.map((w) => this.message(a, w)));
  }
  /** The files of the newest mails that match, by the facts of them alone. Neither a file nor a text is read. */
  async attachments(a: Account, q: MailQuery, mails: number, o?: Under): Promise<FoundFile[]> {
    const all = await this.at(a, (b, c) => b.files(c, q, mails), o);
    return all.flatMap((m) => this.#filesIn(a, m));
  }
  /** One of them again, or null when the mail is there and holds no such file. One in the bin counts as gone. */
  async attachment(a: Account, ref: MailRef, id: string, o?: Under): Promise<FoundFile | null> {
    const m = await this.at(a, (b, c) => b.filed(c, ref.messageId), o);
    if (m.threadId !== ref.threadId || m.draft || m.away) throw notThere();
    return this.#filesIn(a, m).find((f) => f.id === id) ?? null;
  }
  #filesIn(a: Account, m: Filed): FoundFile[] {
    const { ref, date, from, to, subject, sent } = this.summary(a, m);
    return m.attachments.map((f) => ({
      ...{ ref, ...f, name: this.#p.mask(f.name).text, date, from, to, subject, sent },
    }));
  }

  /** One mail as its provider holds it, for code. An id that this account does not hold in this thread is not there. */
  whole(a: Account, ref: MailRef, o?: Under): Promise<Whole> {
    return this.at(
      a,
      async (b, c) => {
        const w = await b.message(c, ref.messageId);
        if (w.threadId !== ref.threadId || w.draft) throw notThere();
        return w;
      },
      o,
    );
  }
  wholeThread(a: Account, ref: MailRef, limit: number, o?: Under): Promise<Whole[]> {
    return this.at(
      a,
      async (b, c) => {
        const all = await b.thread(c, ref.threadId, limit);
        if (all.length === 0) throw notThere();
        return all;
      },
      o,
    );
  }
  summary(a: Account, h: Head): MailSummary {
    return summaryOf(h, { account: a.id, mask: this.#p.mask });
  }
  message(a: Account, w: Whole): MailMessage {
    return messageOf(w, { account: a.id, mask: this.#p.mask });
  }
}
const notThere = (): XinuError => new XinuError('not_found', 'there is no such mail in this account');
