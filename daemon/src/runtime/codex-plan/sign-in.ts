/**
 * The owner's sign-in at their ChatGPT plan, by the vendor's own way for a machine without a browser: the program shows
 * an address and a code, the owner opens the one on any device and types the other. The program keeps its sign-in in a
 * folder of its own. Nothing here reads that folder, and no token of it passes through the daemon.
 *
 * A later "Sign in with ChatGPT" would take the place of `#byCode` alone.
 */
import { existsSync } from 'node:fs';
import { mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { type PlanModel, type PlanSignIn, maskedAddress } from '../../models/plan-door.ts';
import { needsSignIn, signedInAgain } from '../../models/profiles.ts';
import type { Clock } from '../../ports.ts';
import type { Store } from '../../store/index.ts';
import { forgetAccount, loginEnded } from '../claude-plan/billing.ts';
import type { PlanHolds, PlanSignInKey } from '../claude-plan/holds.ts';
import { type Kept, dropKept, keptAccounts, readKept, writeKept } from './kept.ts';
import type { Room } from './limits.ts';
import { modelsOf } from './models.ts';
import { Program, type ProgramParts, type StartProgram } from './program.ts';
import { Refused } from './rpc.ts';
import { HOSTS } from './settings.ts';

/** The vendor's code lasts as long. */
const CODE_MS = 15 * 60_000;
/** So long does `start` wait for the address and the code before it lets the page ask again. */
const SHOWN_MS = 20_000;
/** A list older than this is asked for anew when somebody looks at it. */
const FRESH_MS = 6 * 60 * 60_000;
const LIMITS_MS = 8_000;
const PLAIN = /^[A-Za-z0-9_-]{1,64}$/;

export interface SignInParts {
  program: ProgramParts;
  store: () => Store;
  clock: Clock;
  log: () => Logger;
  holds: PlanHolds;
  /** Installs the program when it is not there; rejects when that fails. */
  installed: () => Promise<void>;
  /** The folder with one folder for each sign-in. */
  logins: string;
  /** The slug under which it is billed; null when the account is no sign-in of this program. */
  providerOf: (account: string) => string | null;
}

/** A sign-in that is on its way. */
interface Pending {
  readonly stop: AbortController;
  shown: { verificationUrl: string; userCode: string } | null;
  done: Promise<void>;
}

export class SignIns {
  readonly #p: SignInParts;
  readonly #pending = new Map<string, Pending>();
  readonly #failed = new Map<string, string>();
  readonly #refreshing = new Set<string>();
  /** Those that are being signed out. Whoever asks for it meanwhile waits for the same end. */
  readonly #ending = new Map<string, Promise<void>>();
  /** Every start of the program that has not ended, by account. */
  readonly #up = new Map<string, Set<() => Promise<void>>>();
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
  readonly #start: StartProgram = async (o) => {
    if (this.#isOver) throw stopping();
    const up = this.#up.get(o.account) ?? new Set();
    this.#up.set(o.account, up);
    const started = await this.#p.program.start(o);
    // Whoever stops us has ended all that was up by then, and this one was not.
    if (this.#isOver) {
      await started.end();
      throw stopping();
    }
    const end = async (): Promise<void> => {
      up.delete(end);
      await started.end();
    };
    up.add(end);
    void started.child.exited.then(
      () => up.delete(end),
      () => up.delete(end),
    );
    return { ...started, end };
  };

  #busy<T>(work: Promise<T>): Promise<T> {
    this.#atWork.add(work);
    const over = (): void => void this.#atWork.delete(work);
    work.then(over, over);
    return work;
  }

  /** The folder of one sign-in. Its name comes from a row of ours, and is still held to be no path. */
  folder(account: string): string {
    if (!PLAIN.test(account))
      throw new XinuError('invalid_argument', `"${account}" is not a plain account name`);
    return join(this.#p.logins, account);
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

  state(account: string): PlanSignIn {
    const provider = this.#p.providerOf(account);
    // One that is on its way out. Whoever lists the sign-ins at that moment still asks for it.
    if (provider === null) return { step: 'signed_out' };
    const key = { provider, profile: account };
    const pending = this.#pending.get(account);
    if (pending !== undefined) return { step: 'waiting', ...pending.shown };
    const reason = this.#failed.get(account);
    if (reason !== undefined) return { step: 'failed', reason };
    const kept = this.#kept(account);
    // A restore signs out, also where the file lies there still.
    if (this.#p.store().readTx((r) => needsSignIn(r, account))) return { step: 'signed_out' };
    // After a restore on another Mac the note is there and the sign-in is not. That it is there is all we look at.
    if (kept === null || !existsSync(join(this.folder(account), 'auth.json'))) return { step: 'signed_out' };
    const since = this.#p.holds.signInLostSince(key);
    if (since !== null) return { step: 'lost', since };
    return { step: 'signed_in', plan: kept.plan, ...(kept.email === undefined ? {} : { email: kept.email }) };
  }

  /** Begins it, and comes back when there is something to show, or when that takes long. */
  async begin(account: string): Promise<void> {
    const ending = this.#ending.get(account);
    if (ending !== undefined) await ending;
    this.#keyOf(account);
    if (this.#pending.has(account)) return;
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
      const who = await program.readAccount();
      if (who.kind !== 'plan')
        throw new XinuError('unsupported', 'that sign-in has no ChatGPT plan behind it');
      signal.throwIfAborted();
      await this.#note(account, program, who);
      this.#p.holds.signInOk(this.#keyOf(account));
      this.#p.store().tx((t) => signedInAgain(t, account));
    } finally {
      late.cancel();
      signal.removeEventListener('abort', stopped);
      await program.end();
    }
  }

  /** Asks the program what the plan has, and keeps the answer. */
  async #note(account: string, program: Program, who: { plan: string; email?: string }): Promise<void> {
    await program.readLimits(LIMITS_MS);
    const models = await modelsOf(program, this.#p.log());
    const room = program.limits.room(null);
    this.#keyOf(account);
    this.#keep(account, {
      ...{ plan: who.plan, models, at: this.#p.clock.now() },
      ...(who.email === undefined ? {} : { email: maskedAddress(who.email) }),
      ...(room === null ? {} : { room: shownOf(room) }),
    });
  }

  async cancel(account: string): Promise<void> {
    this.#failed.delete(account);
    const pending = this.#pending.get(account);
    pending?.stop.abort();
    await pending?.done;
  }

  /** Also for an account that is on its way out or gone, and as often as it is asked for. */
  signOut(account: string): Promise<void> {
    const ending =
      this.#ending.get(account) ??
      this.#signOut(account, this.folder(account)).finally(() => this.#ending.delete(account));
    this.#ending.set(account, ending);
    return ending;
  }
  async #signOut(account: string, folder: string): Promise<void> {
    await this.cancel(account);
    if (existsSync(join(folder, 'auth.json'))) {
      // The program tells the vendor. When it cannot, the folder goes all the same.
      try {
        const program = await Program.start(this.#program, {
          ...{ account, canCheck: false, signal: new AbortController().signal },
        });
        await program.line.ask('account/logout').finally(() => program.end());
      } catch (e) {
        this.#p.log().error('codex_plan.sign_out', e);
      }
    }
    await this.#erase(account);
  }

  /** Ends what works with a sign-in, and takes away all that is kept of it. */
  async #erase(account: string): Promise<void> {
    this.#pending.get(account)?.stop.abort();
    await Promise.all([...(this.#up.get(account) ?? [])].map((end) => end()));
    await this.#pending.get(account)?.done;
    this.#up.delete(account);
    this.#failed.delete(account);
    await rm(this.folder(account), { recursive: true, force: true });
    const hadLogin = this.#kept(account) !== null;
    const isStaying = this.#p.providerOf(account) !== null;
    this.#p.holds.forget(account);
    this.#p.store().tx((t) => {
      dropKept(t, account);
      if (isStaying) loginEnded(t, account, { had: hadLogin, now: this.#p.clock.now() });
      else forgetAccount(t, account);
    });
  }

  /** Signs out what belongs to an account that is not there any more. */
  sweep(): Promise<void> {
    return this.#busy(this.#sweep());
  }
  async #sweep(): Promise<void> {
    if (this.#isOver) return;
    await mkdir(this.#p.logins, { recursive: true, mode: 0o700 });
    const known = new Set([
      ...(await readdir(this.#p.logins)),
      ...this.#p.store().readTx((r) => keptAccounts(r)),
      ...this.#pending.keys(),
    ]);
    for (const account of known)
      if (!this.#isOver && PLAIN.test(account) && this.#p.providerOf(account) === null)
        await this.signOut(account);
  }

  /** Ends everything that is on its way. Nothing is started or written after it. */
  async stop(): Promise<void> {
    this.#isOver = true;
    for (const p of this.#pending.values()) p.stop.abort();
    await Promise.all([...this.#up.values()].flatMap((ends) => [...ends].map((end) => end())));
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
    const kept = this.#kept(account);
    if (kept === null) return;
    const now = shownOf(room);
    if (kept.room?.usedPct !== now.usedPct || kept.room.fullAgainAt !== now.fullAgainAt)
      this.#keep(account, { ...kept, room: now });
  }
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
const RAN_OUT = 'the code ran out before it was typed; begin again';
const NOT_DONE = 'the sign-in was not finished on the page of the vendor';
const stopping = (): XinuError => new XinuError('conflict', 'Xinu Bot is stopping');
const gone = (): XinuError =>
  new XinuError('provider_error', 'the program ended before the sign-in was done');

const shownOf = ({ usedPct, fullAgainAt }: Room): { usedPct: number; fullAgainAt?: number } => ({
  usedPct,
  ...(fullAgainAt === undefined ? {} : { fullAgainAt }),
});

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
