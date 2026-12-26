/**
 * The owner's sign-in at their ChatGPT plan, by the vendor's own way for a machine without a browser: the program shows
 * an address and a code, the owner opens the one on any device and types the other. The program keeps its sign-in in a
 * folder of its own. Nothing here reads that folder, and no token of it passes through the daemon.
 *
 * A later "Sign in with ChatGPT" would take the place of `#byCode` alone.
 */
import { linkSync, lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { type PlanModel, type PlanSignIn, maskedAddress } from '../../models/plan-door.ts';
import { forgetRefusals } from '../../models/plan-refusals.ts';
import { needsSignIn, signedInAgain } from '../../models/profiles.ts';
import type { Clock } from '../../ports.ts';
import type { Store, Tx } from '../../store/index.ts';
import { digested, lapseBilling, lastAccount, rememberAccount } from '../claude-plan/billing.ts';
import type { PlanHolds, PlanSignInKey } from '../claude-plan/holds.ts';
import { closeSignInCards } from '../claude-plan/sign-in-cards.ts';
import type { SdkAccount } from '../claude-plan/transport.ts';
import { type PlanLogins, signedOut } from '../plan-logins.ts';
import { type Kept, dropKept, keptAccounts, readKept, writeKept } from './kept.ts';
import type { Room } from './limits.ts';
import { modelsOf } from './models.ts';
import { type Account, Program, type ProgramParts, type StartProgram, type Started } from './program.ts';
import { Refused } from './rpc.ts';
import { HOSTS } from './settings.ts';

/** The vendor's code lasts as long. */
const CODE_MS = 15 * 60_000;
/** So long may the list of the models take after a sign-in. Without it the sign-in stands all the same. */
const LIST_MS = 60_000;
/** So long does `start` wait for the address and the code before it lets the page ask again. */
const SHOWN_MS = 20_000;
/** A list older than this is asked for anew when somebody looks at it. */
const FRESH_MS = 6 * 60 * 60_000;
const LIMITS_MS = 8_000;
/** The file in which the program keeps its sign-in, and its second name while the vendor is told that it ends. */
const [LOGIN, LEAVING] = ['auth.json', 'auth.leaving'];
/**
 * What the program writes in its log when the vendor did not hear of a sign-out. It says it nowhere else, and takes its
 * own file away all the same (`auth/manager.rs` and `auth/revoke.rs` of rust-v0.180.0, read 2026-12-25).
 */
const NOT_TOLD = /failed to revoke auth tokens/;
/** The vendor has heard it, and knows no such sign-in any more. */
const NOT_KNOWN = /failed to revoke \w+: 4(?!08|29)\d\d/;
const MOST_LOG = 16 * 1024;

export interface SignInParts {
  program: ProgramParts;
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
  /** Null before the program has named them, and again when the code was typed. */
  shown: { verificationUrl: string; userCode: string } | null;
  done: Promise<void>;
}

export class SignIns {
  readonly #p: SignInParts;
  readonly #pending = new Map<string, Pending>();
  readonly #failed = new Map<string, string>();
  readonly #refreshing = new Set<string>();
  /** How to end each start of the program that has not ended. */
  readonly #up = new Set<() => Promise<void>>();
  /** What goes on in the background, and every start that is under way: `stop` waits for them. */
  readonly #atWork = new Set<Promise<unknown>>();
  #isOver = false;
  readonly #program: ProgramParts;

  constructor(p: SignInParts) {
    this.#p = p;
    this.#program = { ...p.program, start: this.start };
  }

  /** The start that everybody uses, so that signing out can end what still works with the sign-in. */
  readonly start: StartProgram = (o) => this.#busy(this.#start(o));

  /**
   * Whoever takes the sign-in away ends this start too, also while it is under way: they wait until it is there and gone
   * again, or it would make the folder anew behind them.
   */
  async #start(o: Parameters<StartProgram>[0]): Promise<Started> {
    if (this.#isOver) throw stopping();
    const { logins, program } = this.#p;
    const stop = new AbortController();
    const under = Promise.withResolvers<Started | null>();
    let ending: Promise<void> | null = null;
    const end = (): Promise<void> => {
      stop.abort();
      // Only a confirmed shutdown releases the login. Share an attempt, but allow a failed one to be retried.
      return (ending ??= under.promise
        .then((s) => s?.end())
        .then(done, (e: unknown) => {
          ending = null;
          throw e;
        }));
    };
    const over = logins.begins(o.account, end, o.isFarewell);
    this.#up.add(end);
    const done = (): void => {
      over();
      this.#up.delete(end);
    };
    let started: Started;
    try {
      started = await program.start({ ...o, signal: AbortSignal.any([o.signal, stop.signal]) });
    } catch (e) {
      under.resolve(null);
      done();
      throw e;
    }
    under.resolve(started);
    // Sign-out marks the account before it waits for a pending login to stop.
    if (stop.signal.aborted || (!o.isFarewell && logins.isLeaving(o.account))) {
      await end();
      throw this.#isOver ? stopping() : signedOut();
    }
    void started.child.exited.then(end, end).catch((e: unknown) => this.#p.log().error('codex_plan.end', e));
    return { ...started, end };
  }

  #busy<T>(work: Promise<T>): Promise<T> {
    this.#atWork.add(work);
    const over = (): void => void this.#atWork.delete(work);
    work.then(over, over);
    return work;
  }

  #keyOf(account: string): PlanSignInKey {
    const provider = this.#p.providerOf(account);
    if (provider === null)
      throw new XinuError('invalid_argument', `${account} is not a sign-in at a ChatGPT plan`);
    return { provider, profile: account };
  }
  #kept(account: string): Kept | null {
    return this.#p.store().readTx((r) => readKept(r, account));
  }
  #keep(account: string, kept: Kept): void {
    this.#p.store().tx((t) => writeKept(t, account, kept, this.#p.clock.now()));
  }

  /** That it is there is all that is looked at. */
  #hasLogin(account: string): boolean {
    const folder = this.#p.logins.folder(account);
    return entry(folder)?.isDirectory() === true && entry(join(folder, LOGIN))?.isFile() === true;
  }

  state(account: string): PlanSignIn {
    const provider = this.#p.providerOf(account);
    // One that is on its way out. Whoever lists the sign-ins at that moment still asks for it.
    if (provider === null) return { step: 'signed_out' };
    if (this.#p.logins.isLeaving(account)) return { step: 'signed_out', isLeaving: true };
    const key = { provider, profile: account };
    const pending = this.#pending.get(account);
    if (pending !== undefined) return { step: 'waiting', ...pending.shown };
    const reason = this.#failed.get(account);
    if (reason !== undefined) return { step: 'failed', reason };
    const kept = this.#kept(account);
    // A restore signs out, also where the file lies there still.
    if (this.#p.store().readTx((r) => needsSignIn(r, account))) return { step: 'signed_out' };
    // After a restore on another Mac the note is there and the sign-in is not.
    if (kept === null || !this.#hasLogin(account)) return { step: 'signed_out' };
    const since = this.#p.holds.signInLostSince(key);
    if (since !== null) return { step: 'lost', since };
    return { step: 'signed_in', plan: kept.plan, ...(kept.email === undefined ? {} : { email: kept.email }) };
  }

  /**
   * Begins it, and comes back when there is something to show, or when that takes long. Whoever is signed in is signed
   * out first: the next one can be somebody else, for whom nothing holds that the owner has signed of this one.
   */
  async begin(account: string): Promise<void> {
    this.#keyOf(account);
    if (this.#pending.has(account)) return;
    if (this.#hasLogin(account) || this.#p.logins.isLeaving(account)) {
      await this.#p.logins.signOut(account).catch(() => {
        throw new XinuError('provider_error', STILL_IN);
      });
      // Somebody else has asked for the same meanwhile.
      if (this.#pending.has(account)) return;
    }
    this.#failed.delete(account);
    const isShown = Promise.withResolvers<void>();
    const fresh: Pending = { stop: new AbortController(), shown: null, done: Promise.resolve() };
    this.#pending.set(account, fresh);
    fresh.done = this.#byCode(account, fresh, isShown.resolve)
      .catch((e: unknown) => {
        if (fresh.stop.signal.aborted) return;
        this.#p.log().error('codex_plan.sign_in', e);
        this.#failed.set(account, whyNot(e));
      })
      .finally(() => {
        this.#pending.delete(account);
        isShown.resolve();
      });
    const late = this.#p.clock.setTimer(SHOWN_MS, isShown.resolve);
    await isShown.promise;
    late.cancel();
  }

  async #byCode(account: string, pending: Pending, shown: () => void): Promise<void> {
    const { signal } = pending.stop;
    await Promise.race([this.#p.installed(), aborted(signal)]);
    const program = await Program.start(this.#program, { account, canCheck: true, signal });
    const late = this.#p.clock.setTimer(CODE_MS, () => program.line.close(new XinuError('timeout', RAN_OUT)));
    const stopped = (): void => program.line.close();
    signal.addEventListener('abort', stopped, { once: true });
    try {
      signal.throwIfAborted();
      const over = Promise.withResolvers<JsonObject>();
      let id: string | null = null;
      const early: JsonObject[] = [];
      program.listen({
        notice: (method, params) => {
          if (method !== 'account/login/completed') return;
          if (id === null) early.push(params);
          else if (params['loginId'] === id) over.resolve(params);
        },
        request: () => false,
      });
      const r = await program.line.ask('account/login/start', { type: 'chatgptDeviceCode' });
      const { loginId, verificationUrl, userCode } = r;
      if (typeof loginId !== 'string' || !isVendors(verificationUrl) || !isCode(userCode))
        throw new XinuError('provider_error', 'the program gave no address and no code');
      id = loginId;
      const before = early.find((x) => x['loginId'] === loginId);
      if (before !== undefined) over.resolve(before);
      pending.shown = { verificationUrl, userCode };
      shown();
      const end = await Promise.race([
        over.promise,
        program.line.over.then((why) => Promise.reject(why ?? gone())),
      ]);
      if (end['success'] !== true) throw new XinuError('provider_error', NOT_DONE);
      // The code is typed, so its time is over and there is nothing more to show.
      late.cancel();
      pending.shown = null;
      const who = await program.readAccount();
      if (who.kind !== 'plan')
        throw new XinuError('unsupported', 'that sign-in has no ChatGPT plan behind it');
      signal.throwIfAborted();
      this.#signedIn(account, who);
      const slow = this.#p.clock.setTimer(LIST_MS, () => program.line.close());
      await this.#note(account, program, who)
        .catch((e: unknown) => this.#p.log().error('codex_plan.models', e))
        .finally(() => slow.cancel());
    } finally {
      late.cancel();
      signal.removeEventListener('abort', stopped);
      await program.end();
    }
  }

  /**
   * Keeps who has signed in, before anything more is asked. When it is not surely the one from before, what the owner
   * signed of the bill was said of another, so it has to be signed anew.
   */
  #signedIn(account: string, who: Extract<Account, { kind: 'plan' }>): void {
    const [key, now] = [this.#keyOf(account), this.#p.clock.now()];
    const { plan, email, workspace } = who;
    const id: SdkAccount = {
      ...(email === undefined ? {} : { email }),
      ...(workspace === undefined ? {} : { organization: workspace }),
    };
    this.#p.store().tx((t) => {
      const before = lastAccount(t, account);
      if (before !== null && !isSame(before, digested(t, id))) lapseBilling(t, account, now);
      rememberAccount(t, account, id, now);
      // `at`: its models are asked for by whoever looks at them, should they not come now.
      writeKept(
        t,
        account,
        { ...{ plan, models: [], at: 0 }, ...(email === undefined ? {} : { email: maskedAddress(email) }) },
        now,
      );
      signedInAgain(t, account);
      forgetRefusals(t, account);
      closeSignInCards(t, account);
    });
    this.#p.holds.signInOk(key);
  }

  /** Asks the program what the plan has, and keeps the answer. */
  async #note(account: string, program: Program, who: { plan: string; email?: string }): Promise<void> {
    await program.readLimits(LIMITS_MS);
    const models = await modelsOf(program, this.#p.log());
    const room = shownOf(program.limits.room(null));
    this.#keyOf(account);
    this.#keep(account, {
      ...{ plan: who.plan, models, at: this.#p.clock.now() },
      ...(who.email === undefined ? {} : { email: maskedAddress(who.email) }),
      ...(room === null ? {} : { room }),
    });
  }

  async cancel(account: string): Promise<void> {
    this.#failed.delete(account);
    const pending = this.#pending.get(account);
    pending?.stop.abort();
    await pending?.done;
  }

  /**
   * The program tells the vendor that the sign-in ends (`PlanLogins`). It takes its own file away before it does, so the
   * file has a second name until the vendor has heard it: with that it can be told again. Nothing here reads it.
   */
  async tell(account: string): Promise<void> {
    const folder = this.#p.logins.folder(account);
    if (!prepareFarewell(folder)) return;
    await this.#p.installed();
    let log = '';
    const start: StartProgram = async (o) => {
      const started = await this.start({ ...o, isFarewell: true });
      started.child.stderr.on('data', (part: Buffer) => {
        log = (log + part.toString('utf8')).slice(-MOST_LOG);
      });
      return started;
    };
    const { signal } = new AbortController();
    const program = await Program.start({ ...this.#program, start }, { account, canCheck: false, signal });
    try {
      await program.line.ask('account/logout');
      // It has written its log before it answered that, and by the next answer all of it has come.
      const { kind } = await program.readAccount();
      if (kind !== 'none' || (NOT_TOLD.test(log) && !NOT_KNOWN.test(log)))
        throw new XinuError('provider_error', 'OpenAI could not be told that the sign-in ends');
    } finally {
      await program.end();
    }
  }

  /** The row of the program's own goes with the sign-in. */
  drop(t: Tx, account: string): boolean {
    this.#failed.delete(account);
    const had = readKept(t, account) !== null;
    dropKept(t, account);
    return had;
  }
  known = (): string[] => this.#p.store().readTx((r) => keptAccounts(r));

  /** At a start: what a sign-out left open, what has no account any more, and what a restore has signed out. */
  sweep(): Promise<void> {
    return this.#busy(this.#sweep());
  }
  async #sweep(): Promise<void> {
    if (this.#isOver) return;
    const { logins, store } = this.#p;
    await logins.sweep();
    const lost = this.known().filter(
      (account) =>
        store().readTx((r) => needsSignIn(r, account)) &&
        this.#hasLogin(account) &&
        !this.#pending.has(account),
    );
    for (const account of lost) await logins.forget(account);
  }

  /** Ends everything that is on its way. Nothing is started or written after it. */
  async stop(): Promise<void> {
    this.#isOver = true;
    for (const p of this.#pending.values()) p.stop.abort();
    await Promise.all([...this.#up].map((end) => end()));
    await Promise.all([...this.#pending.values()].map((p) => p.done));
    // One can begin another, as a list that is asked for again starts the program.
    while (this.#atWork.size > 0) await Promise.allSettled(this.#atWork);
  }

  models(account: string): PlanModel[] {
    const isIn = this.state(account).step === 'signed_in';
    const kept = this.#kept(account);
    if (kept === null || !isIn) return [];
    if (this.#p.clock.now() - kept.at > FRESH_MS) this.#refresh(account);
    return kept.models;
  }

  /** In the background, because the owner is looking at the list. */
  #refresh(account: string): void {
    if (this.#refreshing.has(account)) return;
    this.#refreshing.add(account);
    const work = (async () => {
      const signal = new AbortController().signal;
      const program = await Program.start(this.#program, { account, canCheck: true, signal });
      try {
        const who = program.account;
        if (who.kind === 'plan') await this.#note(account, program, who);
        else this.#p.holds.signInLost(this.#keyOf(account), 'the program is not signed in any more');
      } finally {
        await program.end();
      }
    })()
      .catch((e: unknown) => this.#p.log().error('codex_plan.refresh', e))
      .finally(() => this.#refreshing.delete(account));
    void this.#busy(work);
  }

  room(account: string): { usedPct: number; fullAgainAt?: number } | null {
    return this.#kept(account)?.room ?? null;
  }
  /** What a talk has heard of the plan. */
  noteRoom(account: string, room: Room): void {
    const [kept, now] = [this.#kept(account), shownOf(room)];
    if (kept === null || now === null) return;
    if (kept.room?.usedPct !== now.usedPct || kept.room.fullAgainAt !== now.fullAgainAt)
      this.#keep(account, { ...kept, room: now });
  }
}

const entry = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });

/** PlanLogins has stopped every writer. Finish both names before letting the program back in. */
function prepareFarewell(folder: string): boolean {
  const dir = entry(folder);
  if (dir === undefined) return false;
  const invalid = () => new XinuError('provider_error', 'the saved sign-in could not be used for sign-out');
  if (!dir.isDirectory()) throw invalid();
  const [login, leaving] = [join(folder, LOGIN), join(folder, LEAVING)];
  const [current, retry] = [entry(login), entry(leaving)];
  if ((current && !current.isFile()) || (retry && !retry.isFile())) throw invalid();
  if (current === undefined) {
    if (retry === undefined) return false;
    if (retry.nlink !== 1n) throw invalid();
    linkSync(leaving, login);
  } else {
    // A stop between making the second name and logout leaves the pair intact.
    if (retry && current.dev === retry.dev && current.ino === retry.ino && current.nlink === 2n) return true;
    if (current.nlink !== 1n || (retry && retry.nlink !== 1n)) throw invalid();
    if (retry !== undefined) unlinkSync(leaving);
    linkSync(login, leaving);
  }
  return true;
}

/** Rejects when it is given up. An installation goes on without the one who waited for it. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const stop = (): void => reject(new XinuError('provider_error', 'the sign-in was given up'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}
/** The program's code for a request that the vendor does not take. Whatever else went wrong has another. */
const NOT_FOR_YOU = -32600;
const STILL_IN = 'whoever was signed in here could not be signed out at OpenAI yet; try again in a while';
const RAN_OUT = 'the code ran out before it was typed; begin again';
const NOT_DONE = 'the sign-in was not finished on the page of the vendor';
const stopping = (): XinuError => new XinuError('conflict', 'Xinu Bot is stopping');
const gone = (): XinuError =>
  new XinuError('provider_error', 'the program ended before the sign-in was done');

/** Two without an address could be anybody. */
const isSame = (a: SdkAccount, b: SdkAccount): boolean =>
  a.email !== undefined && a.email === b.email && a.organization === b.organization;

/** Null: there is nothing to show, as the vendor named no share. */
const shownOf = ({ usedPct, fullAgainAt }: Room): { usedPct: number; fullAgainAt?: number } | null =>
  usedPct === null ? null : { usedPct, ...(fullAgainAt === undefined ? {} : { fullAgainAt }) };

/** One plain sentence. What the vendor said can be long and is not for a page. */
function whyNot(e: unknown): string {
  if (e instanceof Refused)
    return e.code === NOT_FOR_YOU
      ? 'the vendor gave no code. Switch on sign-in by device code in the security settings of ChatGPT, then begin again'
      : 'OpenAI could not be reached; try again in a while';
  return e instanceof XinuError ? e.message : 'the program could not be started';
}

/** The owner is sent there with a code in hand, so it is a page of the vendor and of nobody else. */
function isVendors(url: unknown): url is string {
  const u = typeof url === 'string' ? URL.parse(url) : null;
  return (
    u !== null && u.protocol === 'https:' && HOSTS.includes(u.host) && u.username === '' && u.password === ''
  );
}
const isCode = (code: unknown): code is string =>
  typeof code === 'string' && /^[A-Za-z0-9-]{4,20}$/.test(code);
