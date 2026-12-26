/**
 * The folders in which the programs of the vendors keep the owner's sign-ins at their plans, and what works with them.
 * A sign-in has a folder of its own, named after its account. Nothing here looks into one: it goes as a whole (LN-42).
 */
import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Store, Tx } from '../store/index.ts';
import { forgetAccount, lastAccount, loginEnded } from './claude-plan/billing.ts';

const PLAIN = /^[A-Za-z0-9_-]{1,64}$/;
/** So long the vendor may be told, and so long what runs may take to end. The folder goes all the same. */
const PATIENCE_MS = 15_000;

export interface PlanLoginParts {
  /** The folder with one folder for each sign-in. */
  root: string;
  store: () => Store;
  clock: Clock;
  log: () => Logger;
  /** Takes away what holds a sign-in back. */
  letGo: (account: string) => void;
  /** Gives up a sign-in that is on its way. */
  giveUp?: (account: string) => Promise<void>;
  /** The program tells the vendor. It alone may still begin something with a sign-in that is being taken away. */
  tell?: (account: string) => Promise<void>;
  /** Drops the rows that a program has of its own for it, and says whether there were any. */
  drop?: (t: Tx, account: string) => boolean;
  /** The accounts that something is kept of, besides those that have a folder. */
  known?: () => string[];
}

/** For whoever still wants to work with a sign-in that is gone. Its form hands the message on to the next model. */
export const signedOut = (): XinuError =>
  new XinuError('provider_quota', 'you signed out of this plan, so it stopped here', { ownText: true });

export class PlanLogins {
  readonly #p: PlanLoginParts;
  /** How to end each thing that works with a sign-in now. */
  readonly #up = new Map<string, Set<() => Promise<void>>>();
  /** Those that are being signed out. Whoever asks for it meanwhile waits for the same end. */
  readonly #ending = new Map<string, Promise<void>>();
  readonly #telling = new Set<string>();

  constructor(p: PlanLoginParts) {
    this.#p = p;
  }

  /** Its name comes from a row of ours, and is still held to be no path. */
  folder(account: string): string {
    if (!PLAIN.test(account))
      throw new XinuError('invalid_argument', `"${account}" is not a plain account name`);
    return join(this.#p.root, account);
  }

  /**
   * Whatever is about to use a sign-in says so before it touches the folder, and how it is ended. It calls what it gets
   * back once it is over. Refused for a sign-in that is on its way out, as nothing may make its folder anew.
   */
  begins(account: string, end: () => Promise<void>): () => void {
    const isOpen = !this.#ending.has(account) && this.#isThere(account);
    if (!isOpen && !this.#telling.has(account)) throw signedOut();
    const up = this.#up.get(account) ?? new Set();
    this.#up.set(account, up.add(end));
    return () => {
      up.delete(end);
      if (up.size === 0 && this.#up.get(account) === up) this.#up.delete(account);
    };
  }

  /** Comes back when no sign-out of it is under way. */
  async settled(account: string): Promise<void> {
    await this.#ending.get(account);
  }

  /**
   * Ends what works with a sign-in and takes away all that is kept of it. Also for an account that is on its way out or
   * gone, and as often as it is asked for. When it throws, it can be called again.
   */
  async signOut(account: string): Promise<void> {
    const folder = this.folder(account);
    const ending =
      this.#ending.get(account) ?? this.#signOut(account, folder).finally(() => this.#ending.delete(account));
    this.#ending.set(account, ending);
    await ending;
  }

  async #signOut(account: string, folder: string): Promise<void> {
    const { giveUp, tell, letGo, drop, store, clock } = this.#p;
    await giveUp?.(account);
    if (tell !== undefined) {
      this.#telling.add(account);
      await this.#inTime(account, tell(account)).finally(() => this.#telling.delete(account));
    }
    await Promise.all([...(this.#up.get(account) ?? [])].map((end) => this.#inTime(account, end())));
    await rm(folder, { recursive: true, force: true });
    letGo(account);
    store().tx((t) => {
      const isKnown = lastAccount(t, account) !== null;
      const had = (drop?.(t, account) ?? false) || isKnown;
      if (isThere(t, account)) loginEnded(t, account, { had, now: clock.now() });
      else forgetAccount(t, account);
    });
  }

  /** Neither a failure nor silence keeps a sign-in from going. */
  async #inTime(account: string, work: Promise<void>): Promise<void> {
    const late = Promise.withResolvers<never>();
    const timer = this.#p.clock.setTimer(PATIENCE_MS, () =>
      late.reject(new XinuError('timeout', 'it did not end in time')),
    );
    try {
      await Promise.race([work, late.promise]);
    } catch (e) {
      this.#p.log().error('plan_logins.sign_out', e, { account });
    } finally {
      timer.cancel();
    }
  }

  /**
   * At a start: signs out what has no account any more. A sign-in that was made after the copy of an update has no row
   * after a way back, so nobody would ever take it away. One that is marked as going is Connections' to end.
   */
  async sweep(): Promise<void> {
    // The folders first, then the rows: a sign-in that is made meanwhile has its row before it has a folder.
    const found = new Set([...(await foldersIn(this.#p.root)), ...(this.#p.known?.() ?? [])]);
    const rows = this.#p.store().readTx((r) => r.prepare('SELECT id FROM accounts').all([]));
    const there = new Set(rows.map((x) => String(x['id'])));
    for (const account of found) {
      if (there.has(account) || !PLAIN.test(account)) continue;
      try {
        await this.signOut(account);
      } catch (e) {
        this.#p.log().error('plan_logins.sweep', e, { account });
      }
    }
  }

  #isThere(account: string): boolean {
    return this.#p.store().readTx((r) => isThere(r, account));
  }
}

/** Whether the account stands, and is not going. */
function isThere(r: Pick<Tx, 'prepare'>, account: string): boolean {
  return (
    r.prepare("SELECT 1 FROM accounts WHERE id = ? AND state <> 'removing'").get([account]) !== undefined
  );
}

async function foldersIn(root: string): Promise<string[]> {
  try {
    return await readdir(root);
  } catch (e) {
    // Nobody has signed in yet.
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw e;
  }
}
