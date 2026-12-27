import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import { openOf } from '../store/index.ts';
import { choicesFor, type Claim } from './choice.ts';
import { type Client, newState } from './oauth.ts';
import type { Parts } from './parts.ts';
import { besideDraft } from './programs.ts';
import { descriptorNow, descriptorOf, suiteOf } from './registry.ts';
import { draftOf } from './renewal.ts';
import { allRows, changeRow, findRow, holderOf, isRoot, type Stamp, stateOf } from './rows.ts';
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
  phase: 'consent' | 'exchange' | 'choice';
  start: OAuthStart | null;
  secret: { state: string; verifier: string; redirect: string } | null;
  q: OAuthRequest;
  client: Client | null;
  registration?: Record<string, string>;
  guide?: string;
  choice: Pending | null;
  timer: { cancel(): void };
}
/** Access that has passed and waits for the owner to choose. */
export interface Pending extends Passed {
  id: string;
  claim: Claim;
  answer: Extract<SignInAnswer, { status: 'pending_identity' }>;
}
export interface Passed {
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
}

/** The newest try of a row. `waits`: what comes once it is over. */
interface Newest {
  n: number;
  isOver: boolean;
  waits: (() => void)[];
}

/** The sign-ins under way, at most one for each connection, and what the apps show of them (rules 5, 26 to 28 and 47). */
export class Attempts {
  readonly #p: Parts;
  readonly #attempts = new Map<string, Attempt>();
  /** Also of one that was taken out of the list and goes on, so that an older one never comes in its place (rule 5). */
  readonly #newest = new Map<string, Newest>();
  /** Who ended the last sign-in of a row, for the device that comes later. */
  readonly #finished = new Map<string, { deviceId: string; until: number }>();
  /** Registrations of other accounts that a service did not take for this one. */
  readonly #refused = new Map<string, Set<string>>();

  constructor(p: Parts) {
    this.#p = p;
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

  stop(): void {
    for (const a of this.#attempts.values()) a.timer.cancel();
    this.#attempts.clear();
  }

  /** What the apps show of a sign-in under way. */
  shown(rootId: string): { phase: 'consent' | 'choice'; at: number; deviceId: string } | null {
    const a = this.#attempts.get(rootId);
    if (a === undefined || a.until <= this.#p.clock.elapsed()) return null;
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
    o: Omit<Attempt, 'n' | 'rootId' | 'until' | 'ends' | 'timer' | 'choice' | 'start'>,
  ): Attempt {
    const last = this.#newest.get(rootId);
    const n = (last?.n ?? 0) + 1;
    this.#newest.set(rootId, { n, isOver: false, waits: last?.waits ?? [] });
    this.end(rootId);
    const { clock } = this.#p;
    const attempt: Attempt = {
      ...{ ...o, n, rootId, choice: null, start: null },
      ...{ until: clock.elapsed() + ATTEMPT_MS, ends: clock.now() + ATTEMPT_MS },
      timer: clock.setTimer(ATTEMPT_MS, () => {
        if (this.#attempts.get(rootId) !== attempt) return;
        this.end(rootId);
        this.touch(rootId);
      }),
    };
    this.#attempts.set(rootId, attempt);
    return attempt;
  }
  /** Ends a sign-in. What it had been given is taken back at the service, unless it is that of a working one. */
  end(rootId: string): void {
    const a = this.#attempts.get(rootId);
    if (a === undefined) return;
    a.timer.cancel();
    this.#attempts.delete(rootId);
    if (a.choice !== null) void this.giveBack(a.root, a.choice);
    // One in its exchange goes on, and says itself when it is over.
    if (a.phase !== 'exchange') this.over(a);
  }
  /** Whatever came of it. Nothing happens when a newer one is under way, or when it waits for the owner to choose. */
  over(attempt: Attempt): void {
    const newest = this.#newest.get(attempt.rootId);
    if (newest?.n !== attempt.n || this.#attempts.get(attempt.rootId) === attempt) return;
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
    const newest = this.#newest.get(attempt.rootId);
    if (newest === undefined || newest.n === attempt.n || newest.isOver)
      return this.giveBack(attempt.root, x);
    newest.waits.push(() => void this.giveBack(attempt.root, x));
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

  /** `key`: whose access it is; null when the service names nobody, undefined when it was not found out. */
  async giveBack(
    root: Account,
    x: Pick<Passed, 'slot' | 'registration'> & { key?: string | null | undefined },
  ): Promise<void> {
    if (x.slot.tokens === undefined) return;
    try {
      const by = suiteOf(stateOf(root).service) ?? (await descriptorOf(root));
      if (by?.revoke === undefined) return;
      // To end it at the service would end the access of the connection that holds this identity (rule 47).
      if (typeof x.key === 'string') {
        if (this.#p.store().readTx((r) => holderOf(r, x.key ?? '')) !== null) return;
      } else if (this.#leftWith(root)) return;
      const rows = this.#p.store().readTx(allRows);
      const isNamed = typeof x.key === 'string';
      const beside = await besideDraft(this.#p.bundles, rows, {
        root,
        registration: x.registration,
        isNamed,
      });
      // At another server of the same issuer a connection works as the same program, and could end with it.
      if (beside.length > 0) return this.#leave(stateOf(root).service, beside);
      await by.revoke(root, draftOf(x.slot), x.registration);
    } catch (e) {
      this.#p.log().error('connections.give_back', e, { account: root.id });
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
