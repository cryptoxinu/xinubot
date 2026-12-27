import { putNotice } from '../engine/health.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { openOf } from '../store/index.ts';
import { choicesFor, type Claim } from './choice.ts';
import { type Client, newState } from './oauth.ts';
import type { Parts } from './parts.ts';
import { besideDraft, programWith } from './programs.ts';
import { descriptorNow, descriptorOf, suiteOf } from './registry.ts';
import { draftOf } from './renewal.ts';
import { allRows, changeRow, findRow, holderOf, isRoot, type Stamp, stateOf } from './rows.ts';
import type { Sharing } from './sharing.ts';
import type {
  Account,
  Allowed,
  Choice,
  Identity,
  OAuthRequest,
  OAuthStart,
  Proof,
  SignInAnswer,
  SignInLasts,
  Slot,
  Use,
} from './types.ts';
import { forgotten, nameOf, removeByOf } from './words.ts';

/** Where access is given. All servers that were added by an address are one service, and each has its own issuer. */
function placeOf(a: Account): string {
  const { service } = stateOf(a);
  const d = descriptorNow(a);
  const issuer = d?.signIn === 'oauth' ? d.oauth?.(a, 'read').issuer : undefined;
  return JSON.stringify([service, issuer ?? null]);
}

/** How long a consent and a choice are open (07, section 11). */
export const ATTEMPT_MS = 10 * 60 * 1000;

export interface By {
  deviceId: string;
  clientOpId: string;
}
/** A sign-in under way. It lives in memory beside the row and is stored nowhere (rule 48). */
export interface Attempt {
  /** Which try of its row it is. */
  n: number;
  by: By;
  rootId: string;
  /** The account as it was at the start, for giving back what a sign-in brought when the row is gone. */
  root: Account;
  /** The row that the owner asked for. More access is for this one alone. */
  asked: string;
  parts: string[];
  stamp: Stamp;
  use: Use;
  /** On `clock.elapsed()`, and as a time of day for the apps. */
  until: number;
  ends: number;
  /** `signature`: the access works, and waits in here until the owner has signed for the service (L36 rule 34). */
  phase: 'consent' | 'exchange' | 'choice' | 'signature';
  start: OAuthStart | null;
  secret: { state: string; verifier: string; redirect: string } | null;
  q: OAuthRequest;
  client: Client | null;
  registration?: Record<string, string>;
  guide?: string;
  choice: Pending | null;
  staged: Staged | null;
  timer: { cancel(): void };
}
/** Access that has passed and waits for the owner to choose. */
export interface Pending extends Passed {
  id: string;
  claim: Claim;
  answer: Extract<SignInAnswer, { status: 'pending_identity' }>;
}
/** Access that has passed and waits for the signature. `from`: the same person is connected there until then. */
export interface Staged extends Passed {
  from?: Extract<Claim, { kind: 'elsewhere' }>;
}
export interface Passed {
  /** When it was shown to work. */
  at: number;
  slot: Slot;
  registration?: Record<string, string>;
  identity: Identity | null;
  key: string | null;
  allowed: Map<string, Allowed>;
  /** What each of them may do now. */
  uses: Map<string, Use>;
  proof: Proof;
  /** What the proof has read, for the row that this access was tried for. */
  keep: ((t: Tx) => void) | undefined;
  lasts: SignInLasts | undefined;
  /** The names of the entries that are no secret. */
  open: string[];
  /** The service has said that this access holds no more, so nothing of it is left to be ended. */
  hasEnded?: boolean;
}

/**
 * What became of access that nobody has put in force. `told`: it stays, for a connection works with it or could end
 * with it, and the page of that one says so. `later`: once it is known what becomes of the others of the same program.
 * `left`: it is still at the service, and only the owner can end it there.
 */
export type GivenBack = 'ended' | 'told' | 'later' | 'left';

/** The newest try of a row. `waits`: what comes once it is over. */
interface Newest {
  n: number;
  isOver: boolean;
  waits: (() => void)[];
}

/** The sign-ins under way, at most one for each connection, and what the apps show of them (rules 5, 26 to 28 and 47). */
export class Attempts {
  readonly #p: Parts;
  readonly sharing: Sharing;
  readonly #attempts = new Map<string, Attempt>();
  /** Also of one that was taken out of the list and goes on, so that an older one never comes in its place (rule 5). */
  readonly #newest = new Map<string, Newest>();
  /** Who ended the last sign-in of a row, for the device that comes later. */
  readonly #finished = new Map<string, { deviceId: string; until: number }>();
  /** Registrations of other accounts that a service did not take for this one. */
  readonly #refused = new Map<string, Set<string>>();
  readonly #giving = new Set<Promise<GivenBack>>();

  constructor(p: Parts, sharing: Sharing) {
    [this.#p, this.sharing] = [p, sharing];
  }

  of(rootId: string): Attempt | undefined {
    return this.#attempts.get(rootId);
  }
  /** One that was put aside for a choice goes on. */
  again(attempt: Attempt): void {
    this.#attempts.set(attempt.rootId, attempt);
  }
  /** It ended well, on this device. */
  finished(attempt: Attempt): void {
    this.drop(attempt);
    this.#finished.set(attempt.rootId, {
      deviceId: attempt.by.deviceId,
      until: this.#p.clock.elapsed() + ATTEMPT_MS,
    });
    this.#refused.delete(attempt.rootId);
  }
  refuse(rootId: string, client: string): void {
    this.#refused.set(rootId, (this.#refused.get(rootId) ?? new Set<string>()).add(client));
  }
  isRefused(rootId: string, client: string): boolean {
    return this.#refused.get(rootId)?.has(client) === true;
  }

  /** At a stop. What waits for a signature is given back while that can still be done, and the row says so. */
  async stop(): Promise<void> {
    const all = [...this.#attempts.values()];
    for (const a of all) a.timer.cancel();
    this.#attempts.clear();
    // Nothing comes of any of them, and only then is it known what each may end.
    for (const a of all) if (a.phase !== 'exchange') this.sharing.leave(a);
    // Of a key nothing is at the service that could be ended.
    for (const a of all) if (a.staged?.slot.tokens !== undefined) this.#giveUp(a, a.staged);
    while (this.#giving.size > 0) await Promise.all(this.#giving);
  }

  /** What the apps show of a sign-in under way. */
  shown(rootId: string): { phase: 'consent' | 'choice'; at: number; deviceId: string } | null {
    const a = this.#attempts.get(rootId);
    if (a === undefined || a.phase === 'signature' || a.until <= this.#p.clock.elapsed()) return null;
    return { phase: a.phase === 'choice' ? 'choice' : 'consent', at: a.ends, deviceId: a.by.deviceId };
  }
  /** The device that finished it a moment ago, or null. */
  finishedBy(rootId: string): string | null {
    const f = this.#finished.get(rootId);
    return f === undefined || f.until <= this.#p.clock.elapsed() ? null : f.deviceId;
  }

  /** A sign-in that begins ends the one before, whichever device had begun it. */
  begin(
    rootId: string,
    o: Omit<Attempt, 'n' | 'rootId' | 'until' | 'ends' | 'timer' | 'choice' | 'staged' | 'start'>,
  ): Attempt {
    const last = this.#newest.get(rootId);
    const n = (last?.n ?? 0) + 1;
    this.#newest.set(rootId, { n, isOver: false, waits: last?.waits ?? [] });
    this.end(rootId);
    const { clock } = this.#p;
    const attempt: Attempt = {
      ...{ ...o, n, rootId, choice: null, staged: null, start: null },
      ...{ until: clock.elapsed() + ATTEMPT_MS, ends: clock.now() + ATTEMPT_MS },
      timer: clock.setTimer(ATTEMPT_MS, () => {
        if (this.#attempts.get(rootId) !== attempt) return;
        this.end(rootId);
        this.touch(rootId);
      }),
    };
    this.#attempts.set(rootId, attempt);
    if (o.phase === 'exchange') this.sharing.enter(attempt);
    return attempt;
  }
  /** Its one answer has come. From here on it may have access. */
  answered(attempt: Attempt): void {
    Object.assign(attempt, { secret: null, phase: 'exchange' });
    this.sharing.enter(attempt);
  }
  /** Ends a sign-in. What it had been given is taken back at the service, unless it is that of a working one. */
  end(rootId: string): void {
    const a = this.#attempts.get(rootId);
    if (a === undefined) return;
    a.timer.cancel();
    this.#attempts.delete(rootId);
    if (a.phase !== 'exchange') this.sharing.leave(a);
    if (a.choice !== null) void this.giveBack(a.root, a.choice);
    if (a.staged !== null) {
      this.#unstaged(rootId, a.staged);
      this.#giveUp(a, a.staged);
    }
    // One in its exchange goes on, and says itself when it is over.
    if (a.phase !== 'exchange') this.over(a);
  }
  /**
   * Its access is given up, so there is nothing to sign for any more. Until the service has ended it the row says so,
   * for this process could end before that. A row that is going says it with what it has.
   */
  #unstaged(rootId: string, x: Staged): void {
    const { store, clock } = this.#p;
    store().tx((t) => {
      const root = findRow(t, rootId);
      if (root === null || root.state === 'removing') return;
      const { staged, ending = 0 } = stateOf(root);
      if (staged === undefined) return;
      const more = x.slot.tokens === undefined ? {} : { ending: ending + 1 };
      changeRow(t, clock, rootId, { connection: { staged: undefined, shown: undefined, ...more } });
    });
  }
  /** Gives back what waited for a signature, and writes down what became of it. */
  #giveUp({ rootId, root }: Attempt, x: Staged): void {
    const work = this.giveBack(root, x, (met) => this.#known(root, x, met));
    this.sharing.givesUp(rootId, work);
  }
  /** Whoever has signed in is told when their access stays at the service, together with the note that it was there. */
  #known(root: Account, x: Staged, met: GivenBack): void {
    const { store, clock } = this.#p;
    if (x.slot.tokens === undefined) return;
    store().tx((t) => {
      const now = findRow(t, root.id);
      const { staged, ending = 0 } = now === null ? {} : stateOf(now);
      if (staged?.at === x.at)
        changeRow(t, clock, root.id, { connection: { staged: { ...staged, ended: true } } });
      else if (ending > 0)
        changeRow(t, clock, root.id, { connection: { ending: ending === 1 ? undefined : ending - 1 } });
      if (met !== 'left') return;
      putNotice(t, {
        ...{ code: 'connection_forgotten', actions: ['ack'] },
        text: forgotten(nameOf(root), removeByOf(root)),
      });
    });
  }
  /** Whatever came of it. Nothing happens when a newer one is under way, or when it waits for the owner to choose. */
  over(attempt: Attempt): void {
    if (this.#attempts.get(attempt.rootId) === attempt) return;
    this.sharing.leave(attempt);
    const newest = this.#newest.get(attempt.rootId);
    if (newest?.n !== attempt.n) return;
    newest.isOver = true;
    for (const go of newest.waits.splice(0)) go();
  }
  /** A second start ends the first, however far that one has come (rule 5). */
  mustBeNewest({ rootId, n }: Attempt): void {
    if ((this.#newest.get(rootId)?.n ?? n) !== n) throw new XinuError('conflict', 'this sign-in is over');
  }
  /**
   * What a try brought that came to nothing. Many services end every access of a person at once, and with it what a
   * newer try is about to get. So it waits for the end of that one, when it is known who holds what.
   */
  async cameToNothing(attempt: Attempt, x: Parameters<Attempts['giveBack']>[1]): Promise<void> {
    this.sharing.leave(attempt);
    const newest = this.#newest.get(attempt.rootId);
    if (newest === undefined || newest.n === attempt.n || newest.isOver)
      return void (await this.giveBack(attempt.root, x));
    newest.waits.push(() => void this.giveBack(attempt.root, x));
  }
  /** The same of one that was signed and could not be stored. */
  async wasNotStored(attempt: Attempt, x: Staged): Promise<void> {
    this.sharing.leave(attempt);
    const known = (met: GivenBack): void => this.#known(attempt.root, x, met);
    if ((await this.giveBack(attempt.root, x, known)) === 'later') known('later');
  }
  /** This one is over. Another may have begun after it, and that one goes on. */
  drop(attempt: Attempt): void {
    attempt.timer.cancel();
    if (this.#attempts.get(attempt.rootId) === attempt) this.#attempts.delete(attempt.rootId);
  }
  /** In the transaction of a removal: a sign-in under way ends with it, and what it was given is given back. */
  endAfter(t: Tx, rootId: string): void {
    openOf(t).afterCommit.push(() => this.end(rootId));
  }

  /**
   * `key`: whose access it is; null when the service names nobody, undefined when it was not found out. `known` hears
   * what became of it, which can be long after the answer `later`.
   */
  giveBack(
    root: Account,
    x: Pick<Passed, 'slot' | 'registration' | 'hasEnded'> & { key?: string | null | undefined },
    known: (met: GivenBack) => void = () => undefined,
  ): Promise<GivenBack> {
    const work: Promise<GivenBack> = this.#toEnd(root, x, () => void this.giveBack(root, x, known))
      .then((met) => {
        if (met !== 'later') known(met);
        return met;
      })
      .catch((e: unknown): GivenBack => {
        this.#p.log().error('connections.give_back', e, { account: root.id });
        return 'left';
      })
      .finally(() => this.#giving.delete(work));
    this.#giving.add(work);
    return work;
  }
  async #toEnd(root: Account, x: Parameters<Attempts['giveBack']>[1], again: () => void): Promise<GivenBack> {
    const { sharing } = this;
    if (x.slot.tokens === undefined || x.hasEnded === true) return 'ended';
    try {
      const by = suiteOf(stateOf(root).service) ?? (await descriptorOf(root));
      if (by?.revoke === undefined) return 'left';
      const program = await programWith(root, x.registration);
      const waits = (): boolean => {
        if (program === null || !sharing.isShared(program, root.id)) return false;
        sharing.after(program, root.id, again);
        return true;
      };
      if (waits()) return 'later';
      // To end it at the service would end the access of the connection that holds this identity (rule 47).
      if (typeof x.key === 'string') {
        if (this.#p.store().readTx((r) => holderOf(r, x.key ?? '')) !== null) return 'told';
      } else if (this.#leftWith(root)) return 'told';
      const rows = this.#p.store().readTx(allRows);
      const isNamed = typeof x.key === 'string';
      const beside = await besideDraft(this.#p.bundles, rows, {
        root,
        registration: x.registration,
        isNamed,
      });
      // At another server of the same issuer a connection works as the same program, and could end with it.
      if (beside.length > 0) {
        this.#leave(stateOf(root).service, beside);
        return 'told';
      }
      // Somebody may have signed in while the key store was asked.
      if (waits()) return 'later';
      await sharing.ending(program, async () => {
        await by.revoke?.(root, draftOf(x.slot), x.registration);
      });
      return 'ended';
    } catch (e) {
      this.#p.log().error('connections.give_back', e, { account: root.id });
      return 'left';
    }
  }

  /**
   * It is not known whose access it is, and many services end all that a person gave when one of it is ended. So while a
   * connection to this service has access, nothing is ended there, and its page says what may be left.
   */
  #leftWith(root: Account): boolean {
    const { store } = this.#p;
    const [{ service }, place] = [stateOf(root), placeOf(root)];
    const works = (a: Account): boolean =>
      isRoot(a) && a.state !== 'removing' && stateOf(a).inForce > 0 && placeOf(a) === place;
    const those = store().readTx(allRows).filter(works);
    this.#leave(service, those);
    return those.length > 0;
  }
  /** The pages of these connections say for a while what may be left at the service. */
  #leave(service: string, those: readonly Account[]): void {
    const { store, clock, log } = this.#p;
    if (those.length === 0) return;
    store().tx((t) => {
      for (const { id } of those)
        if (findRow(t, id) !== null) changeRow(t, clock, id, { connection: { left: clock.now() } });
    });
    log().info('connections.left_at_service', { service, accounts: those.map((a) => a.id).join(' ') });
  }

  /** Keeps the new access in memory until the owner has chosen (rule 47). */
  ask(attempt: Attempt, x: Passed, claim: Claim): SignInAnswer {
    this.mustBeNewest(attempt);
    const { clock } = this.#p;
    attempt.phase = 'choice';
    attempt.until = clock.elapsed() + ATTEMPT_MS;
    attempt.ends = clock.now() + ATTEMPT_MS;
    attempt.timer.cancel();
    const { rootId } = attempt;
    attempt.timer = clock.setTimer(ATTEMPT_MS, () => {
      if (this.#attempts.get(rootId) !== attempt) return;
      this.end(rootId);
      this.touch(rootId);
    });
    const answer = {
      ...{ status: 'pending_identity' as const, choiceId: newState().slice(0, 22), why: choicesFor(claim) },
      ...{ shown: x.proof.account, until: attempt.ends, choices: ['move', 'keep', 'cancel'] as Choice[] },
      ...(claim.kind === 'elsewhere' ? { takenIn: claim.space } : {}),
    };
    attempt.choice = { ...x, id: answer.choiceId, claim, answer };
    this.touch(rootId);
    return answer;
  }

  /** Keeps the new access in memory until the owner has signed. The row says how long, and gives it up (L36 rule 34). */
  stage(attempt: Attempt, x: Staged): SignInAnswer {
    this.mustBeNewest(attempt);
    attempt.timer.cancel();
    Object.assign(attempt, { phase: 'signature', staged: x, choice: null, secret: null, start: null });
    const { rootId, by } = attempt;
    this.#attempts.set(rootId, attempt);
    this.#finished.set(rootId, { deviceId: by.deviceId, until: this.#p.clock.elapsed() + ATTEMPT_MS });
    return { status: 'connected', proof: x.proof };
  }
  /** What waits for the signature. */
  stagedOf(rootId: string): { attempt: Attempt; staged: Staged } | null {
    const attempt = this.#attempts.get(rootId);
    return attempt?.staged === undefined || attempt.staged === null
      ? null
      : { attempt, staged: attempt.staged };
  }
  /** What waited for the signature, for the one who puts it in force. It is taken once, whatever follows. */
  signed(rootId: string): { attempt: Attempt; staged: Staged } {
    const attempt = this.#attempts.get(rootId);
    const staged = attempt?.staged;
    if (attempt === undefined || staged === undefined || staged === null)
      throw new XinuError('conflict', 'this sign-in is over');
    attempt.staged = null;
    this.drop(attempt);
    return { attempt, staged };
  }

  /** Whether this device has a consent open for the row. */
  isOpen(rootId: string, deviceId: string): boolean {
    const a = this.#attempts.get(rootId);
    return a !== undefined && a.by.deviceId === deviceId && a.start !== null && a.secret !== null;
  }
  presentStart(rootId: string, deviceId: string): OAuthStart {
    const start = this.isOpen(rootId, deviceId) ? this.#attempts.get(rootId)?.start : null;
    if (start === null || start === undefined) throw new XinuError('conflict', 'this sign-in is over');
    return start;
  }
  presentFinish(rootId: string, deviceId: string): SignInAnswer {
    const a = this.#attempts.get(rootId);
    if (a?.choice !== undefined && a.choice !== null && a.by.deviceId === deviceId) return a.choice.answer;
    if (a?.staged !== undefined && a.staged !== null && a.by.deviceId === deviceId) {
      if (this.sharing.isDoubted(a)) throw new XinuError('conflict', 'this access has to be tried again');
      return { status: 'connected', proof: a.staged.proof };
    }
    const root = this.#p.store().readTx((r) => findRow(r, rootId));
    if (a === undefined && root?.state === 'ok') return { status: 'connected' };
    throw new XinuError('conflict', 'this sign-in is over');
  }

  touch(id: string): void {
    this.#p.store().tx((t) => {
      if (findRow(t, id) !== null) changeRow(t, this.#p.clock, id, {});
    });
  }
}
