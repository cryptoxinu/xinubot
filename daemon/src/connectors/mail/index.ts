import type { MailFrom } from '@xinu/proto';
import type { Reader } from '../../engine/rows.ts';
import { ConnectionError } from '../../connections/oauth.ts';
import { findRow, rootOf, signInOf, stateOf } from '../../connections/rows.ts';
import type { Connections } from '../../connections/service.ts';
import { type Account, type ConnectionReason, type Credentials, mayPass } from '../../connections/types.ts';
import { XinuError } from '../../errors.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { parseHandle } from '../shared/handles.ts';
import type { MaskSecrets } from '../shared/mask.ts';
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

/** Under whose signal a piece of work runs, and whose account it was when it was looked at. */
export interface Under {
  signal?: AbortSignal;
  binding?: number;
}
export interface MailParts {
  clock: Clock;
  store: () => Store;
  connections: () => Pick<Connections, 'use' | 'reportFailure' | 'noteSync'>;
  backends: Readonly<Record<MailBackend['id'], MailBackend>>;
  mask: MaskSecrets;
}

const AGAIN_MS = 2000;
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

/** The account was paused or taken away while something was read from it. Nothing of what came is kept. */
export class WasStopped extends XinuError {
  constructor() {
    super('paused', 'the owner has paused this account');
  }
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

  constructor(p: MailParts) {
    this.#p = p;
  }

  /** The accounts of a space, as they are now. */
  accounts(space: string): Account[] {
    return this.#p.store().readTx((r) =>
      r
        .prepare(
          "SELECT id FROM accounts WHERE kind = 'mail' AND space = ? AND state <> 'removing' ORDER BY id",
        )
        .all([space])
        .flatMap((x) => findRow(r, String(x['id'])) ?? [])
        .filter(isMail),
    );
  }

  /** From whom a mail of this account goes. */
  async from(a: Account): Promise<MailFrom> {
    return this.#p.store().readTx((r) => notedFrom(r, a)) ?? fromIn(await this.at(a, (b, c) => b.profile(c)));
  }

  /**
   * One piece of work with the credentials of one account. A token that was refused is renewed by Connections, and then the
   * same is asked once more; what else fails is told there too, so that the owner gets one card for it.
   */
  async at<T>(a: Account, work: (b: MailBackend, c: Credentials) => Promise<T>, o: Under = {}): Promise<T> {
    const backend = this.#p.backends[configOf(a).backend];
    const once = async (): Promise<T> => {
      const under: { signal?: AbortSignal } = {};
      try {
        return await this.#p.connections().use(
          a.id,
          a.space,
          async (c, signal) => {
            under.signal = signal;
            const got = await work(backend, c);
            // A pause that came with the last byte: what was read counts for nothing.
            if (signal.aborted) throw new WasStopped();
            return got;
          },
          o.signal,
          o.binding,
        );
      } catch (e) {
        if (under.signal?.aborted === true && o.signal?.aborted !== true) throw new WasStopped();
        throw e;
      }
    };
    const slot = this.#slotOf(a.id);
    try {
      const got = await once();
      this.#p.connections().noteSync(a.id);
      return got;
    } catch (e) {
      const reason = reasonIn(e);
      if (reason === null) throw e;
      this.#p.connections().reportFailure(a.id, reason, undefined, slot);
      if (reason !== 'expired' || o.signal?.aborted === true) throw e;
      await this.#pause(o.signal);
    }
    try {
      return await once();
    } catch (e) {
      const reason = reasonIn(e);
      if (reason !== null) this.#p.connections().reportFailure(a.id, reason, undefined, this.#slotOf(a.id));
      throw e;
    }
  }
  /** The number of the sign-in that the work begins with, so that a late "no" to an old one says nothing of a new one. */
  #slotOf(id: string): number | undefined {
    return this.#p.store().readTx((r) => {
      const a = findRow(r, id);
      return a === null ? undefined : stateOf(rootOf(r, a)).inForce;
    });
  }
  #pause(signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const end = (): void => {
        timer.cancel();
        reject(new XinuError('tool_failed', 'it was stopped'));
      };
      const timer = this.#p.clock.setTimer(AGAIN_MS, () => {
        signal?.removeEventListener('abort', end);
        resolve();
      });
      signal?.addEventListener('abort', end, { once: true });
    });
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

/** Why the account does not work, when that is why something failed. A pause is no failure of the service. */
export const reasonIn = (e: unknown): ConnectionReason | null =>
  e instanceof ConnectionError ? e.reason : null;
/** The owner has to do something before this account can be read again. */
export function needsOwner(e: unknown): boolean {
  if (e instanceof XinuError && e.code === 'needs_sign_in') return true;
  const reason = reasonIn(e);
  return reason !== null && !mayPass(reason);
}
