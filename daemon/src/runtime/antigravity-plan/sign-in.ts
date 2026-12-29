/**
 * The owner's sign-in at their Google plan, by the maker's own way for a machine without a browser: the program names a
 * page at Google, the owner signs in there on any device, and the page shows a code that comes back to the program. The
 * program keeps its sign-in in a folder of its own. Nothing here reads that folder, no token of it passes through the
 * daemon, and the code is kept nowhere.
 *
 * Whether somebody is signed in is never concluded from what the program wrote. Another start of it is asked, which has
 * nothing but that folder, and its exit code is the answer that its maker documents.
 */
import { lstatSync } from 'node:fs';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import type { PlanModel, PlanSignIn } from '../../models/plan-door.ts';
import { forgetRefusals } from '../../models/plan-refusals.ts';
import { noteSignIn } from '../../installation/payer.ts';
import { needsSignIn, signedInAgain } from '../../models/profiles.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import type { JobResult } from '../../tools/shell/runner.ts';
import { lapseBilling, lastAccount, rememberAccount } from '../claude-plan/billing.ts';
import type { PlanHolds, PlanSignInKey } from '../claude-plan/holds.ts';
import { closeSignInCards } from '../claude-plan/sign-in-cards.ts';
import { type Kept, keptRows } from '../plan-kept.ts';
import type { PlanLogins } from '../plan-logins.ts';
import { endPlanLeavesIn } from '../plan-leaves.ts';
import { PlanStarts } from '../plan-starts.ts';
import { modelsIn } from './models.ts';
import type { StartProgram } from './session.ts';
import { type Purpose, SIGN_IN_HOST } from './settings.ts';
import type { Started } from './talk-line.ts';

/** So long the owner may take at the page. */
const WAITS_MS = 15 * 60_000;
/** So long the program may take to exchange a code, and to do whatever else it does by itself. */
const ANSWER_MS = 60_000;
/** One start of the two or three with which a sign-out is done, which has 15 seconds for all (`PlanLogins`). */
const FAREWELL_MS = 5_000;
/** So long does `start` wait for the page before it lets the owner's page ask again. */
const SHOWN_MS = 20_000;
/** A list older than this is asked for anew when somebody looks at it, and one that did not come not at every look. */
const [FRESH_MS, AGAIN_MS] = [6 * 60 * 60_000, 5 * 60_000];
/** It says a few lines. More than this is not kept. */
const MOST_TEXT = 256 * 1024;
/** What the page shows, or the whole address that it led to. Nothing in it could be a second line for the program. */
const CODE = /^[!-~]{8,4000}$/;

export interface SignInParts {
  start: StartProgram;
  store: () => Store;
  clock: Clock;
  log: () => Logger;
  holds: PlanHolds;
  /** Installs the program when it is not there; rejects when that fails. */
  installed: () => Promise<void>;
  /** The folders of the sign-ins, and what works with each. */
  logins: Pick<PlanLogins, 'begins' | 'folder' | 'forget' | 'isLeaving' | 'signOut' | 'sweep'>;
  /** The slug under which it is billed; null when the account is no sign-in of this program. */
  providerOf: (account: string) => string | null;
}

/** A sign-in that is on its way. */
interface Pending {
  readonly stop: AbortController;
  /** Null before the program has named it, and again when a code was given. */
  page: string | null;
  /** Gives the program the code. */
  give: ((code: string) => void) | null;
  done: Promise<void>;
}
/** How one start went that is no talk. `code`: null when it was ended from here. */
interface Said {
  code: number | null;
  out: string;
}

export const kept = keptRows('antigravity_plan:');

export class SignIns {
  readonly #p: SignInParts;
  readonly #pending = new Map<string, Pending>();
  readonly #failed = new Map<string, string>();
  /** When the list of each was asked for last. */
  readonly #asked = new Map<string, number>();
  readonly #refreshing = new Set<string>();
  readonly #starts: PlanStarts<Parameters<StartProgram>[0], Started>;
  /** The start that everybody uses, so that signing out can end what still works with the sign-in. */
  readonly start: StartProgram;

  constructor(p: SignInParts) {
    this.#p = p;
    this.#starts = new PlanStarts({
      ...{ start: p.start, logins: p.logins, log: p.log, name: 'antigravity_plan' },
    });
    this.start = this.#starts.start;
  }

  #keyOf(account: string): PlanSignInKey {
    const provider = this.#p.providerOf(account);
    if (provider === null)
      throw new XinuError('invalid_argument', `${account} is not a sign-in at a Google plan`);
    return { provider, profile: account };
  }
  #kept(account: string): Kept | null {
    return this.#p.store().readTx((r) => kept.read(r, account));
  }
  /** That it is there is all that is looked at. */
  #hasFolder(account: string): boolean {
    const folder = this.#p.logins.folder(account);
    return lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true;
  }

  state(account: string): PlanSignIn {
    const provider = this.#p.providerOf(account);
    // One that is on its way out. Whoever lists the sign-ins at that moment still asks for it.
    if (provider === null) return { step: 'signed_out' };
    if (this.#p.logins.isLeaving(account)) return { step: 'signed_out', isLeaving: true };
    const pending = this.#pending.get(account);
    if (pending !== undefined)
      return pending.page === null
        ? { step: 'waiting' }
        : { step: 'waiting', verificationUrl: pending.page, takesCode: true };
    const reason = this.#failed.get(account);
    if (reason !== undefined) return { step: 'failed', reason };
    // A restore signs out, also where the folder lies there still. On another Mac the note is there and the folder is not.
    const isOut = this.#p.store().readTx((r) => needsSignIn(r, account));
    if (isOut || this.#kept(account) === null || !this.#hasFolder(account)) return { step: 'signed_out' };
    const since = this.#p.holds.signInLostSince({ provider, profile: account });
    // The program does not say who it is.
    return since === null ? { step: 'signed_in' } : { step: 'lost', since };
  }

  /**
   * Begins it, and comes back when there is a page to show, or when that takes long. Whoever is signed in is signed out
   * first: the next one can be somebody else, for whom nothing holds that the owner has signed of this one.
   */
  async begin(account: string): Promise<void> {
    this.#keyOf(account);
    if (this.#pending.has(account)) return;
    const { logins, clock, log } = this.#p;
    if (this.#hasFolder(account) || logins.isLeaving(account)) {
      // What cannot be ended by the program is taken away all the same, or nobody could sign in here any more.
      await logins.signOut(account).catch(() => logins.forget(account));
      // Somebody else has asked for the same meanwhile.
      if (this.#pending.has(account)) return;
    }
    this.#failed.delete(account);
    const isShown = Promise.withResolvers<void>();
    const fresh: Pending = { stop: new AbortController(), page: null, give: null, done: Promise.resolve() };
    this.#pending.set(account, fresh);
    fresh.done = this.#byPage(account, fresh, isShown.resolve)
      .catch((e: unknown) => {
        if (fresh.stop.signal.aborted) return;
        log().error('antigravity_plan.sign_in', e);
        this.#failed.set(account, e instanceof XinuError ? e.message : 'the program could not be started');
      })
      .finally(() => {
        this.#pending.delete(account);
        isShown.resolve();
      });
    const late = clock.setTimer(SHOWN_MS, isShown.resolve);
    await isShown.promise;
    late.cancel();
  }

  async #byPage(account: string, pending: Pending, shown: () => void): Promise<void> {
    const { signal } = pending.stop;
    await Promise.race([this.#p.installed(), aborted(signal)]);
    await this.#login(account, pending, shown);
    signal.throwIfAborted();
    if (!(await this.#isIn(account, { signal }))) throw new XinuError('provider_auth', NOT_TAKEN);
    signal.throwIfAborted();
    this.#signedIn(account);
    await this.#note(account, signal).catch((e: unknown) =>
      this.#p.log().error('antigravity_plan.models', e),
    );
  }

  /** From the page to the end of the program, which goes once it has made something of a code. */
  async #login(account: string, pending: Pending, shown: () => void): Promise<void> {
    const { signal } = pending.stop;
    const late = Promise.withResolvers<never>();
    // Nobody waits for it in the meantime.
    late.promise.catch(() => undefined);
    const after = (ms: number, why: string) =>
      this.#p.clock.setTimer(ms, () => late.reject(new XinuError('timeout', why)));
    let timer = after(ANSWER_MS, 'the program named no page');
    const started = await this.start({ account, purpose: { kind: 'sign_in' }, door: null, signal });
    try {
      let text = '';
      const hear = (part: Buffer): void => {
        // Whatever it says after its page, its end and the next start say better.
        if (pending.give !== null) return;
        text = (text + part.toString('utf8')).slice(-MOST_TEXT);
        const page = pageIn(text);
        if (page === null) return;
        if (!isGoogles(page)) return late.reject(new XinuError('unsupported', FOREIGN));
        timer.cancel();
        timer = after(WAITS_MS, 'nobody signed in at the page within 15 minutes');
        pending.page = page.href;
        pending.give = (code) => {
          pending.page = null;
          timer.cancel();
          timer = after(ANSWER_MS, 'Google did not answer the code');
          started.child.stdin.write(`${code}\n`);
        };
        shown();
      };
      started.child.stdout.on('data', hear);
      started.child.stderr.on('data', hear);
      // It can end before it has read the code.
      started.child.stdin.on('error', () => undefined);
      await Promise.race([started.child.exited, late.promise, aborted(signal)]);
    } finally {
      timer.cancel();
      [pending.page, pending.give] = [null, null];
      await started.end();
    }
  }

  /** Gives the program the code of the page, and comes back when it is known what came of it, or when that takes long. */
  async code(account: string, code: string): Promise<void> {
    const pending = this.#pending.get(account);
    if (pending === undefined || pending.page === null || pending.give === null)
      throw new XinuError('conflict', 'no sign-in waits for a code. Begin it again');
    const given = code.trim();
    if (!CODE.test(given))
      throw new XinuError('invalid_argument', 'this is not the code that the page of Google shows', {
        field: 'code',
      });
    pending.give(given);
    const late = Promise.withResolvers<void>();
    const timer = this.#p.clock.setTimer(SHOWN_MS, late.resolve);
    await Promise.race([pending.done, late.promise]);
    timer.cancel();
  }

  /**
   * Keeps that somebody has signed in, before anything more is asked. The program does not say who, so it is never surely
   * the one from before, and what the owner signed of the bill has to be signed anew.
   */
  #signedIn(account: string): void {
    const [key, now] = [this.#keyOf(account), this.#p.clock.now()];
    this.#p.store().tx((t) => {
      // Google gives no stable account identity. A fresh login cannot inherit a signed leave.
      endPlanLeavesIn(t, { account, by: 'sign_in', now });
      noteSignIn(t, account, now);
      if (lastAccount(t, account) !== null) lapseBilling(t, account, now);
      rememberAccount(t, account, {}, now);
      // `at`: its models are asked for by whoever looks at them, should they not come now.
      kept.write(t, account, { models: [], at: 0 }, now);
      signedInAgain(t, account);
      forgetRefusals(t, account);
      closeSignInCards(t, account);
    });
    this.#p.holds.signInOk(key);
  }

  /** Asks the program which models there are, and keeps the answer. */
  async #note(account: string, signal: AbortSignal): Promise<void> {
    this.#asked.set(account, this.#p.clock.now());
    const { code, out } = await this.#run(account, { kind: 'models' }, { signal });
    const models = code === 0 ? modelsIn(out) : [];
    if (models.length === 0) throw new XinuError('provider_error', 'the program named no model of Google’s');
    this.#keyOf(account);
    const now = this.#p.clock.now();
    this.#p.store().tx((t) => kept.write(t, account, { models, at: now }, now));
  }

  async #isIn(account: string, o: { signal: AbortSignal; isFarewell?: true }): Promise<boolean> {
    const { code } = await this.#run(account, { kind: 'status' }, o);
    if (code !== 0 && code !== 1)
      throw new XinuError('provider_error', 'the program did not say whether anybody is signed in');
    return code === 0;
  }

  /** One start that does its work by itself and goes. */
  async #run(
    account: string,
    purpose: Purpose,
    { signal, isFarewell }: { signal: AbortSignal; isFarewell?: true },
  ): Promise<Said> {
    const started = await this.start({
      ...{ account, purpose, door: null, signal },
      ...(isFarewell === undefined ? {} : { isFarewell }),
    });
    const late = Promise.withResolvers<null>();
    const timer = this.#p.clock.setTimer(isFarewell ? FAREWELL_MS : ANSWER_MS, () => late.resolve(null));
    try {
      let out = '';
      started.child.stdout.on('data', (part: Buffer) => {
        out = (out + part.toString('utf8')).slice(-MOST_TEXT);
      });
      started.child.stderr.resume();
      started.child.stdin.on('error', () => undefined);
      started.child.stdin.end();
      const end: JobResult | null = await Promise.race([started.child.exited, late.promise, aborted(signal)]);
      return { code: end?.status === 'exited' ? (end.exitCode ?? null) : null, out };
    } finally {
      timer.cancel();
      await started.end();
    }
  }

  async cancel(account: string): Promise<void> {
    this.#failed.delete(account);
    const pending = this.#pending.get(account);
    pending?.stop.abort();
    await pending?.done;
  }

  /**
   * The program signs out (`PlanLogins`). Its exit code does not count: it wants to clear the keychain of the Mac as well,
   * which is closed to it, and calls that a failure. What counts is that nobody is signed in there any more.
   */
  async tell(account: string): Promise<void> {
    if (!this.#hasFolder(account)) return;
    await this.#p.installed();
    const o = { signal: new AbortController().signal, isFarewell: true } as const;
    if (!(await this.#isIn(account, o))) return;
    await this.#run(account, { kind: 'sign_out' }, o);
    if (await this.#isIn(account, o))
      throw new XinuError('provider_error', 'the program of Google did not end the sign-in');
  }

  /** The row of the program's own goes with the sign-in. */
  drop(t: Tx, account: string): boolean {
    this.#failed.delete(account);
    this.#asked.delete(account);
    const had = kept.read(t, account) !== null;
    kept.drop(t, account);
    return had;
  }
  known = (): string[] => this.#p.store().readTx((r) => kept.accounts(r));

  /** At a start: what a sign-out left open, what has no account any more, and what a restore has signed out. */
  sweep(): Promise<void> {
    return this.#starts.busy(this.#sweep());
  }
  async #sweep(): Promise<void> {
    if (this.#starts.isOver) return;
    const { logins, store } = this.#p;
    await logins.sweep();
    const lost = this.known().filter(
      (account) =>
        (store().readTx((r) => needsSignIn(r, account)) || !this.#hasFolder(account)) &&
        !this.#pending.has(account),
    );
    for (const account of lost) await logins.forget(account);
  }

  /** Ends everything that is on its way. Nothing is started or written after it. */
  async stop(): Promise<void> {
    for (const p of this.#pending.values()) p.stop.abort();
    await this.#starts.stop(() => Promise.all([...this.#pending.values()].map((p) => p.done)));
  }

  models(account: string): PlanModel[] {
    const isIn = this.state(account).step === 'signed_in';
    const now = this.#kept(account);
    if (now === null || !isIn) return [];
    if (this.#p.clock.now() - now.at > FRESH_MS) this.#refresh(account);
    return now.models;
  }

  /** In the background, because the owner is looking at the list. */
  #refresh(account: string): void {
    const last = this.#asked.get(account);
    if (this.#refreshing.has(account) || (last !== undefined && this.#p.clock.now() - last < AGAIN_MS))
      return;
    this.#refreshing.add(account);
    const work = (async () => {
      const { signal } = new AbortController();
      this.#asked.set(account, this.#p.clock.now());
      if (await this.#isIn(account, { signal })) await this.#note(account, signal);
      else this.#p.holds.signInLost(this.#keyOf(account), 'the program is not signed in any more');
    })()
      .catch((e: unknown) => this.#p.log().error('antigravity_plan.refresh', e))
      .finally(() => this.#refreshing.delete(account));
    void this.#starts.busy(work);
  }
}

/** Rejects when it is given up. An installation goes on without the one who waited for it. */
function aborted(signal: AbortSignal): Promise<never> {
  const over = Promise.withResolvers<never>();
  over.promise.catch(() => undefined);
  const stop = (): void => over.reject(new XinuError('provider_error', 'the sign-in was given up'));
  if (signal.aborted) stop();
  else signal.addEventListener('abort', stop, { once: true });
  return over.promise;
}
const NOT_TAKEN = 'Google did not take the code. Begin again, and copy all of it from the page';
const FOREIGN = 'its program named a page that is not Google’s';

/** The first address in what the program said, once all of it is there. */
function pageIn(text: string): URL | null {
  const [, found] = /(https?:\/\/\S+)\s/.exec(text) ?? [];
  return found === undefined ? null : URL.parse(found);
}
/** The owner is sent there to type their password, so it is that one page and nobody else's. */
const isGoogles = (u: URL): boolean =>
  u.protocol === 'https:' && u.host === SIGN_IN_HOST && u.username === '' && u.password === '';
