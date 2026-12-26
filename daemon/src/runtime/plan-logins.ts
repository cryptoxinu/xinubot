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
/** So long the vendor may be told each time, and so long what runs may take to end. */
const PATIENCE_MS = 15_000;
/** So long the vendor is asked again to end a sign-in that has no account any more. */
const TRIES_FOR_MS = 24 * 60 * 60_000;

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
  /**
   * The program tells the vendor, and this rejects when it could not. It alone may still begin something with a sign-in
   * that is on its way out. Nothing to end any more is a success.
   */
  tell?: (account: string) => Promise<void>;
  /** Drops the rows that a program has of its own for it, and says whether there were any. */
  drop?: (t: Tx, account: string) => boolean;
  /** The accounts that something is kept of, besides those that have a folder. */
  known?: () => string[];
  /** Has Connections take the account away, which goes on trying to tell the vendor. */
  takeAway?: (t: Tx, account: string) => void;
}

/** For whoever still wants to work with a sign-in that is gone. Its form hands the message on to the next model. */
export const signedOut = (): XinuError =>
  new XinuError('provider_quota', 'you signed out of this plan, so it stopped here', { ownText: true });

/** Since when a sign-in is on its way out. The note goes with the last of what is kept of it. */
const leavingKey = (account: string): string => `${LEAVING}${account}`;
const LEAVING = 'plan_leaving:';

type Ending = { kind: 'stop' | 'sign_out' | 'forget'; done: Promise<void> };

/**
 * From the word of the owner on, nothing is begun with a sign-in, also after a crash. Its folder is needed to end it at
 * the vendor, so that stays until the vendor's program has said that it did, or until nobody tries any more.
 */
export class PlanLogins {
  readonly #p: PlanLoginParts;
  /** How to end each thing that works with a sign-in now. */
  readonly #up = new Map<string, Set<() => Promise<void>>>();
  /** What ends one now. Whoever asks for the same meanwhile waits for it, and for something else goes on after it. */
  readonly #ending = new Map<string, Ending>();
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
   * back once it is over. Refused for a sign-in that is on its way out, as nothing may use it or make its folder anew:
   * only `isFarewell`, the program that tells the vendor, still may.
   */
  begins(account: string, end: () => Promise<void>, isFarewell = false): () => void {
    const isOpen =
      !this.#ending.has(account) &&
      this.#p.store().readTx((q) => isThere(q, account) && leavingSince(q, account) === null);
    if (!isOpen && !(isFarewell && this.#telling.has(account))) throw signedOut();
    const up = this.#up.get(account) ?? new Set();
    this.#up.set(account, up.add(end));
    return () => {
      up.delete(end);
      if (up.size === 0 && this.#up.get(account) === up) this.#up.delete(account);
    };
  }

  /** Whether the owner has signed out, and the vendor has not confirmed it. */
  isLeaving = (account: string): boolean => this.#p.store().readTx((r) => leavingSince(r, account) !== null);

  /** Comes back when nothing ends it any more. */
  async settled(account: string): Promise<void> {
    await this.#ending.get(account)?.done;
  }

  /** Ends what works with it now. All that is kept of it stays. */
  stop(account: string): Promise<void> {
    return this.#end(account, 'stop', () => this.#stop(account));
  }

  /**
   * Ends what works with a sign-in, has the vendor end it, and then takes away all that is kept of it. Also for an
   * account that is on its way out or gone, and as often as it is asked for. It throws when the vendor was not told:
   * then all that is needed to tell them stays, and nothing else uses it.
   */
  signOut(account: string): Promise<void> {
    return this.#end(account, 'sign_out', async () => {
      this.#leaves(account);
      await this.#stop(account);
      await this.#tell(account).catch((e: unknown) => {
        this.#failed(account, e);
        throw e;
      });
      await this.#clear(account);
    });
  }

  /** The same, and takes everything away whatever the vendor has heard. Those that nobody has told are told once. */
  forget(account: string): Promise<void> {
    return this.#end(account, 'forget', async () => {
      const wasTold = this.isLeaving(account);
      this.#leaves(account);
      await this.#stop(account);
      if (!wasTold) await this.#tell(account).catch((e: unknown) => this.#failed(account, e));
      await this.#clear(account);
    });
  }

  async #end(account: string, kind: Ending['kind'], work: () => Promise<void>): Promise<void> {
    this.folder(account);
    const now = this.#ending.get(account);
    if (now?.kind === kind) return now.done;
    const done = (now === undefined ? work() : now.done.then(work, work)).finally(() => {
      if (this.#ending.get(account)?.done === done) this.#ending.delete(account);
    });
    this.#ending.set(account, { kind, done });
    return done;
  }

  /** What was signed of its bill was said of a login that ends now, so the next one has to be signed for anew. */
  #leaves(account: string): void {
    const { store, clock, letGo } = this.#p;
    letGo(account);
    store().tx((t) => {
      const now = clock.now();
      t.prepare(
        'INSERT INTO meta (key, value, created_at) VALUES (?, ?, ?) ON CONFLICT (key) DO NOTHING',
      ).run([leavingKey(account), JSON.stringify(now), now]);
      if (isThere(t, account)) loginEnded(t, account, { had: lastAccount(t, account) !== null, now });
    });
  }

  async #stop(account: string): Promise<void> {
    await this.#p.giveUp?.(account);
    await this.#endAll(account);
  }
  /** Neither a failure nor silence of what runs keeps a sign-in from going. */
  async #endAll(account: string): Promise<void> {
    const ends = [...(this.#up.get(account) ?? [])];
    await Promise.all(ends.map((end) => this.#inTime(end()).catch((e: unknown) => this.#failed(account, e))));
  }

  async #tell(account: string): Promise<void> {
    const { tell } = this.#p;
    if (tell === undefined) return;
    this.#telling.add(account);
    try {
      await this.#inTime(tell(account));
    } finally {
      this.#telling.delete(account);
      await this.#endAll(account);
    }
  }

  async #clear(account: string): Promise<void> {
    const { drop, store, clock, letGo } = this.#p;
    await rm(this.folder(account), { recursive: true, force: true });
    letGo(account);
    store().tx((t) => {
      const had = drop?.(t, account) ?? false;
      if (isThere(t, account)) loginEnded(t, account, { had, now: clock.now() });
      else forgetAccount(t, account);
      t.prepare('DELETE FROM meta WHERE key = ?').run([leavingKey(account)]);
    });
  }

  async #inTime(work: Promise<void>): Promise<void> {
    const late = Promise.withResolvers<never>();
    const timer = this.#p.clock.setTimer(PATIENCE_MS, () =>
      late.reject(new XinuError('timeout', 'it did not end in time')),
    );
    try {
      await Promise.race([work, late.promise]);
    } finally {
      timer.cancel();
    }
  }
  #failed(account: string, e: unknown): void {
    this.#p.log().error('plan_logins.sign_out', e, { account });
  }

  /**
   * At a start: goes on with what was being signed out, and signs out what has no account any more. A sign-in that was
   * made after the copy of an update has no row after a way back, so nobody would ever take it away. One that is marked
   * as going is Connections' to end.
   */
  async sweep(): Promise<void> {
    const { root, known, store, clock, takeAway } = this.#p;
    // The folders first, then the rows: a sign-in that is made meanwhile has its row before it has a folder.
    const folders = [...(await foldersIn(root)), ...(known?.() ?? [])];
    const { rows, leaving } = store().readTx((r) => ({
      rows: new Set(
        r
          .prepare('SELECT id FROM accounts')
          .all([])
          .map((x) => String(x['id'])),
      ),
      leaving: r
        .prepare('SELECT substr(key, ?) AS id FROM meta WHERE substr(key, 1, ?) = ?')
        .all([LEAVING.length + 1, LEAVING.length, LEAVING])
        .map((x) => String(x['id'])),
    }));
    for (const account of new Set([...folders, ...leaving])) {
      if (!PLAIN.test(account)) continue;
      const { isOpen, since } = store().readTx((r) => ({
        isOpen: isThere(r, account),
        since: leavingSince(r, account),
      }));
      if (rows.has(account) && (!isOpen || since === null)) continue;
      try {
        if (!isOpen && since !== null && clock.now() - since >= TRIES_FOR_MS) await this.forget(account);
        else await this.signOut(account);
      } catch (e) {
        this.#p.log().error('plan_logins.sweep', e, { account });
        if (isOpen) store().tx((t) => takeAway?.(t, account));
      }
    }
  }
}

function leavingSince(r: Pick<Tx, 'prepare'>, account: string): number | null {
  const row = r.prepare('SELECT value FROM meta WHERE key = ?').get([leavingKey(account)]);
  return row === undefined ? null : Number(JSON.parse(String(row['value'])));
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
