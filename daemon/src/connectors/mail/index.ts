import type { Reader } from '../../engine/rows.ts';
import { findRow } from '../../connections/rows.ts';
import type { Account, Credentials } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import { AccountWork, type Under, type WorkParts, accountsOf } from '../shared/account-work.ts';
import type { MaskSecrets } from '../shared/mask.ts';
import { messageOf, summaryOf, withinThread } from './message.ts';
import type {
  Head,
  MailBackend,
  MailConfig,
  MailMessage,
  MailQuery,
  MailRef,
  MailSummary,
  MailThreadRef,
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
const BACKENDS: readonly string[] = ['gmail', 'graph', 'imap'] satisfies MailBackend['id'][];
/** A row of mail that somebody here can read. */
const isMail = (a: Account): boolean => a.kind === 'mail' && BACKENDS.includes(configOf(a).backend);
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
  date: number;
  from: string;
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
  /** Files by the facts of them alone; none is opened. */
  async attachments(
    a: Account,
    q: MailQuery & { name?: string },
    limit: number,
    o?: Under,
  ): Promise<FoundFile[]> {
    const { name, ...rest } = q;
    const wanted = name?.toLowerCase();
    const wholes = await this.at(
      a,
      async (b, c) => {
        const out: Whole[] = [];
        for (const h of await b.search(c, { ...rest, hasAttachment: true }, limit))
          out.push(await b.message(c, h.id));
        return out;
      },
      o,
    );
    return wholes
      .flatMap((w) => {
        const { ref, date, from } = this.summary(a, w);
        return w.attachments
          .filter((f) => wanted === undefined || f.name.toLowerCase().includes(wanted))
          .map((f) => ({ ref, ...f, name: this.#p.mask(f.name).text, date, from }));
      })
      .slice(0, limit);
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
