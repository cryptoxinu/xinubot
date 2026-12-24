import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import { untyped } from './bundle.ts';
import { claims, choicesFor, type Claim } from './choice.ts';
import type { Guides } from './guides.ts';
import type { Health } from './health.ts';
import { identityKey, madeFor, claimsOf, plain } from './identity.ts';
import {
  type Client,
  ConnectionError,
  LOOPBACK_PORTS,
  consentAddress,
  isIssuer,
  newState,
  newVerifier,
  reasonOf,
  redirectAddress,
  refusalOf,
  register,
  scopesIn,
} from './oauth.ts';
import type { Tx } from '../store/index.ts';
import { openOf } from '../store/index.ts';
import type { Parts } from './parts.ts';
import { allGuards, descriptorNamed, descriptorOf, guideOf, suiteOf } from './registry.ts';
import { type Access, deadlinesOf, draftOf, serviceOf } from './renewal.ts';
import type { Removals } from './remove.ts';
import {
  allRows,
  changeRow,
  findRow,
  holderOf,
  insertRow,
  isRoot,
  partRows,
  rootOf,
  rowOf,
  stampOf,
  type Stamp,
  stateOf,
  stillHolds,
} from './rows.ts';
import type {
  Account,
  Allowed,
  Choice,
  ConnectionDescriptor,
  Credentials,
  Entry,
  Identity,
  OAuthRequest,
  OAuthStart,
  Proof,
  Redirect,
  SignInAnswer,
  SignInLasts,
  Slot,
  Suite,
  Use,
} from './types.ts';
import { nameOf } from './words.ts';

/** How long a consent and a choice are open (07, section 11). */
export const ATTEMPT_MS = 10 * 60 * 1000;
const PROOF_LETTERS = 80;
/**
 * What an app says in the place of an error when its window was closed and no answer came. Nobody knows why: the owner
 * changed their mind, or the page showed an error that leads nowhere. So no reason is written down.
 */
const WINDOW_CLOSED = 'closed';
FAULT: defineFaultPoints('connections.flow', [...['exchanged', 'proved', 'in_force', 'transferred']]);

export interface By {
  deviceId: string;
  clientOpId: string;
}
/** What a sign-in is for: the row with the bundle, and the rows that it asks for. */
interface Target {
  root: Account;
  suite: Suite | undefined;
  parts: { row: Account; d: ConnectionDescriptor }[];
}
/** A sign-in under way. It lives in memory beside the row and is stored nowhere (rule 48). */
interface Attempt {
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
interface Pending extends Passed {
  id: string;
  claim: Claim;
  answer: Extract<SignInAnswer, { status: 'pending_identity' }>;
}
interface Passed {
  slot: Slot;
  registration?: Record<string, string>;
  identity: Identity | null;
  key: string | null;
  allowed: Map<string, Allowed>;
  /** What each of them may do now. */
  uses: Map<string, Use>;
  proof: Proof;
  lasts: SignInLasts | undefined;
  /** The names of the entries that are no secret. */
  open: string[];
}

export type FinishRequest =
  | { state: string; code: string; iss?: string }
  | { state: string; error: string }
  | { choiceId: string; choice: Choice };

/** Signs an account in, from the first address to the bundle in force (rules 5 to 12, 43, 44 and 46 to 49). */
export class Flow {
  readonly #p: Parts;
  readonly #access: Access;
  readonly #health: Health;
  readonly #removals: Removals;
  readonly #guides: Guides;
  readonly #attempts = new Map<string, Attempt>();
  /** Who ended the last sign-in of a row, for the device that comes later. */
  readonly #finished = new Map<string, { deviceId: string; until: number }>();
  /** Registrations of other accounts that a service did not take for this one. */
  readonly #refused = new Map<string, Set<string>>();

  constructor(p: Parts, o: { access: Access; health: Health; removals: Removals; guides: Guides }) {
    this.#p = p;
    [this.#access, this.#health, this.#removals, this.#guides] = [o.access, o.health, o.removals, o.guides];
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

  async #targetOf(accountId: string): Promise<Target> {
    const { asked, root, parts } = this.#p.store().readTx((r) => {
      const asked = rowOf(r, accountId);
      const root = rootOf(r, asked);
      return { asked, root, parts: partRows(r, root.id) };
    });
    if (asked.state === 'removing' || root.state === 'removing')
      throw new XinuError('conflict', 'it is being removed');
    const suite = suiteOf(stateOf(root).service);
    // For one part, what is granted already goes with it, or was granted before the sign-in was lost. For the suite all.
    const goesOn = (x: Account): boolean => (root.state === 'ok' ? works(x) : stateOf(x).inForce > 0);
    const rows =
      suite === undefined
        ? [root]
        : parts.filter((x) => x.state !== 'removing' && (isRoot(asked) || x.id === asked.id || goesOn(x)));
    const all = await Promise.all(rows.map(async (row) => ({ row, d: await descriptorOf(row) })));
    if (all.length === 0 || all.some((x) => x.d === null)) throw new ConnectionError('not_supported');
    return { root, suite, parts: all.flatMap(({ row, d }) => (d === null ? [] : [{ row, d }])) };
  }

  /** One request for everything that is asked: who it is, and what each part reads. */
  #requestOf({ root, suite, parts }: Target, use: Use, asked: string): OAuthRequest {
    const all = parts.map(({ row, d }) => d.oauth?.(row, useOf(row, { use, asked })) ?? {});
    const base = suite?.oauth(root) ?? all[0] ?? {};
    const scopes = [...new Set([base, ...all].flatMap((q) => q.scopes ?? []))];
    return { ...base, scopes };
  }

  /** The registration this account may use: its own, else the newest of the same guide that was not refused (rule 15). */
  async #registrationOf(
    root: Account,
    guide: string | undefined,
  ): Promise<Record<string, string> | undefined> {
    const own = (await this.#p.bundles.read(root.id)).registration;
    if (own !== undefined) return own;
    if (guide === undefined || guideOf(guide)?.serves !== 'several_accounts') return undefined;
    const others = this.#p
      .store()
      .readTx(allRows)
      .filter((a) => a.id !== root.id && isRoot(a) && a.state !== 'removing' && stateOf(a).inForce > 0);
    for (const a of others.toReversed()) {
      if ((await serviceOf(a)).guide !== guide) continue;
      const { registration } = await this.#p.bundles.read(a.id);
      const id = registration?.['client_id'];
      if (id !== undefined && this.#refused.get(root.id)?.has(id) !== true) return registration;
    }
    return undefined;
  }

  /** The guide that comes before the first sign-in of this row, or null. */
  async needsGuide(rootId: string): Promise<string | null> {
    const root = this.#p.store().readTx((r) => rowOf(r, rootId));
    const { guide, q } = await serviceOf(root);
    if (guide === undefined || (q.client !== undefined && q.client.kind !== 'own_app')) return null;
    return (await this.#registrationOf(root, guide)) === undefined ? guide : null;
  }

  async start(accountId: string, o: { redirect: Redirect; use?: Use }, by: By): Promise<OAuthStart> {
    const target = await this.#targetOf(accountId);
    const { root, suite, parts } = target;
    const d = parts[0]?.d;
    if (suite === undefined && d?.signIn !== 'oauth')
      throw new XinuError('invalid_argument', 'this service has no page to sign in at');
    const { redirect, use = 'read' } = o;
    if (redirect.kind !== (suite?.redirect ?? d?.redirect))
      throw new XinuError('invalid_argument', 'this service leads back in another way');
    if (redirect.kind === 'loopback' && !LOOPBACK_PORTS.includes(redirect.port))
      throw new XinuError('invalid_argument', 'the app waits on none of the three ports');
    const q = this.#requestOf(target, use, accountId);
    const { guide } = await serviceOf(root);
    let registration = await this.#registrationOf(root, guide);
    if (registration === undefined && q.client?.kind === 'dynamic') {
      const { register: address } = await this.#access.endpointsOf(q);
      if (address === undefined) throw new ConnectionError('not_supported');
      const ways =
        redirect.kind === 'app_scheme' ? [redirect] : LOOPBACK_PORTS.map((port) => ({ ...redirect, port }));
      registration = await register(
        this.#p.ask,
        address,
        ways.map((w) => redirectAddress(q, w)),
      );
    }
    if (registration === undefined && q.client?.kind !== 'metadata_document') {
      if (guide !== undefined) this.#guides.begin(root.id, guide);
      throw new ConnectionError('setup_incomplete', { accountId: root.id });
    }
    const client = await this.#access.clientOf(q, registration);
    const secret = { state: newState(), verifier: newVerifier(), redirect: redirectAddress(q, redirect) };
    // The row again: it may be going since.
    const stamp = this.#p.store().readTx((r) => {
      const now = [root.id, ...parts.map((x) => x.row.id)].map((id) => rowOf(r, id));
      if (now.some((x) => x.state === 'removing')) throw new XinuError('conflict', 'it is being removed');
      return stampOf(now);
    });
    const attempt = this.#begin(root.id, {
      ...{ by, root, asked: accountId, parts: parts.map((x) => x.row.id), stamp, use, q, client, secret },
      phase: 'consent',
      ...(registration === undefined ? {} : { registration }),
      ...(guide === undefined ? {} : { guide }),
    });
    attempt.start = {
      url: consentAddress(client, q, secret),
      ...{ state: secret.state, expiresAt: attempt.ends, show: 'open' },
    };
    this.#touch(root.id);
    return attempt.start;
  }

  /** A sign-in that begins ends the one before, whichever device had begun it. */
  #begin(
    rootId: string,
    o: Omit<Attempt, 'rootId' | 'until' | 'ends' | 'timer' | 'choice' | 'start'>,
  ): Attempt {
    this.#end(rootId);
    const { clock } = this.#p;
    const attempt: Attempt = {
      ...{ ...o, rootId, choice: null, start: null },
      ...{ until: clock.elapsed() + ATTEMPT_MS, ends: clock.now() + ATTEMPT_MS },
      timer: clock.setTimer(ATTEMPT_MS, () => {
        if (this.#attempts.get(rootId) !== attempt) return;
        this.#end(rootId);
        this.#touch(rootId);
      }),
    };
    this.#attempts.set(rootId, attempt);
    return attempt;
  }
  /** Ends a sign-in. What it had been given is taken back at the service, unless it is that of a working one. */
  #end(rootId: string): void {
    const a = this.#attempts.get(rootId);
    if (a === undefined) return;
    a.timer.cancel();
    this.#attempts.delete(rootId);
    if (a.choice !== null) void this.#giveBack(a.root, a.choice);
  }
  /** This one is over. Another may have begun after it, and that one goes on. */
  #drop(attempt: Attempt): void {
    attempt.timer.cancel();
    if (this.#attempts.get(attempt.rootId) === attempt) this.#attempts.delete(attempt.rootId);
  }
  /** In the transaction of a removal: a sign-in under way ends with it, and what it was given is given back. */
  endAfter(t: Tx, rootId: string): void {
    openOf(t).afterCommit.push(() => this.#end(rootId));
  }

  /** `key`: whose access it is; null when the service names nobody, undefined when it was not found out. */
  async #giveBack(
    root: Account,
    x: Pick<Passed, 'slot' | 'registration'> & { key?: string | null | undefined },
  ): Promise<void> {
    if (x.slot.tokens === undefined) return;
    try {
      const isInUse = this.#p.store().readTx((r) => {
        // To end it at the service would end the access of the connection that holds this identity (rule 47).
        if (x.key !== undefined) return x.key !== null && holderOf(r, x.key) !== null;
        const now = findRow(r, root.id);
        return now !== null && now.state !== 'removing' && stateOf(now).inForce > 0;
      });
      if (isInUse) return;
      const by = suiteOf(stateOf(root).service) ?? (await descriptorOf(root));
      await by?.revoke?.(root, draftOf(x.slot), x.registration);
    } catch (e) {
      this.#p.log().error('connections.give_back', e, { account: root.id });
    }
  }

  async finish(accountId: string, q: FinishRequest, by: By): Promise<SignInAnswer> {
    const root = this.#p.store().readTx((r) => rootOf(r, rowOf(r, accountId)));
    const attempt = this.#attempts.get(root.id);
    if ('choiceId' in q) return this.#choose(root.id, attempt, q, by);
    const secret = attempt?.secret;
    if (attempt === undefined || secret?.state !== q.state || attempt.until <= this.#p.clock.elapsed())
      throw new XinuError(
        'conflict',
        'this sign-in is over',
        this.finishedBy(root.id) === null ? {} : { reason: 'finished' },
      );
    if ('error' in q && q.error === WINDOW_CLOSED) {
      this.#end(root.id);
      this.#touch(root.id);
      throw new XinuError('conflict', 'this sign-in is over');
    }
    // One answer, whatever it is: the first one wins and a repeated one finds nothing.
    attempt.secret = null;
    attempt.phase = 'exchange';
    try {
      this.#checkIssuer(attempt.q, 'iss' in q ? q.iss : undefined, 'error' in q);
      if ('error' in q) throw new ConnectionError(refusalOf(q.error));
      if (attempt.client === null) throw new XinuError('conflict', 'this sign-in is over');
      const { client, q: asked, registration } = attempt;
      const tokens = await this.#p.tokens.exchange(client, asked, { ...secret, code: q.code });
      FAULT: fault('exchanged');
      const claims = claimsOf(tokens.id);
      if (
        claims !== null &&
        client.issuer !== undefined &&
        !madeFor(claims, client.issuer, client.id, asked.issuerInToken)
      )
        throw new ConnectionError('issuer_changed');
      const slot: Slot = { tokens };
      return await this.#settle(attempt, slot, registration);
    } catch (e) {
      this.#drop(attempt);
      throw this.#failed(root.id, attempt, e);
    }
  }

  /** Before the code is used (rule 7). */
  #checkIssuer(q: OAuthRequest, iss: string | undefined, isError: boolean): void {
    if (iss === undefined && (q.issAdvertised !== true || isError)) return;
    if (iss === undefined || q.issuer === undefined || !isIssuer(q.issuer, iss))
      throw new ConnectionError('issuer_changed');
  }

  /** Writes down why a sign-in came to nothing. A connection that works keeps working and says nothing of it. */
  #failed(rootId: string, attempt: Attempt, e: unknown): unknown {
    const reason = reasonOf(e);
    if (reason === null) return e;
    // Not for this account, or gone at the service: either way this one needs a set-up of its own (rule 15).
    const isOfProgram = reason === 'setup_incomplete' || reason === 'client_not_accepted';
    if (isOfProgram && attempt.client !== null) {
      const refused = this.#refused.get(rootId) ?? new Set<string>();
      this.#refused.set(rootId, refused.add(attempt.client.id));
    }
    this.#p.store().tx((t) => {
      const root = findRow(t, rootId);
      if (root === null || !stillHolds(t, new Map([[rootId, attempt.stamp.get(rootId) ?? -1]]))) return;
      if (root.state !== 'ok') changeRow(t, this.#p.clock, rootId, { connection: { reason } });
      else changeRow(t, this.#p.clock, rootId, {});
      if (reason !== 'admin_must_approve') return;
      // Only the parts that do not work yet wait for the administrator.
      for (const id of attempt.parts) {
        const part = id === rootId ? null : findRow(t, id);
        if (part !== null && !works(part)) changeRow(t, this.#p.clock, id, { connection: { reason } });
      }
    });
    if (isOfProgram && attempt.guide !== undefined) this.#guides.begin(rootId, attempt.guide);
    return e instanceof ConnectionError ? e : new ConnectionError(reason);
  }

  /** Tries what the owner has typed for a key service (rule 12). Values that work stay in use when these do not. */
  async tryEntered(root: Account, by: By): Promise<SignInAnswer> {
    const target = await this.#targetOf(root.id);
    const { entered = {}, slots } = await this.#p.bundles.read(root.id);
    const d = target.parts[0]?.d;
    const wanted = d?.signIn === 'none' ? [] : (d?.entries ?? [ONE_KEY]);
    const before = slots[stateOf(root).inForce]?.entries ?? {};
    const given = Object.fromEntries(
      wanted.flatMap((x) => {
        const value = entered[x.name] ?? before[x.name] ?? x.default;
        return value === undefined ? [] : [[x.name, value]];
      }),
    );
    if (wanted.some((x) => x.optional !== true && given[x.name] === undefined))
      throw new ConnectionError('key_missing');
    const attempt = this.#begin(root.id, {
      ...{ by, root, asked: root.id, parts: [root.id], stamp: stampOf([root]), use: 'read', q: {} },
      ...{ client: null, secret: null, phase: 'exchange' },
    });
    try {
      return await this.#settle(attempt, { entries: given }, undefined);
    } catch (e) {
      this.#drop(attempt);
      const met = reasonOf(e);
      // What was typed and refused is not kept.
      if (met !== 'server_unreachable')
        await this.#p.bundles
          .change(root.id, untyped)
          .catch((x: unknown) => this.#p.log().error('connections.entered', x, { account: root.id }));
      const refused = met === 'expired' || met === 'revoked' || met === 'client_not_accepted';
      throw this.#failed(root.id, attempt, refused ? new ConnectionError('key_rejected') : e);
    }
  }

  /** New access in memory: who it is, what it may do, and that it works. Only then anything is stored (rule 49). */
  async #settle(
    attempt: Attempt,
    slot: Slot,
    registration: Record<string, string> | undefined,
  ): Promise<SignInAnswer> {
    const c = draftOf(slot);
    let key: string | null | undefined;
    try {
      const { root, suite, parts } = await this.#targetOf(attempt.rootId);
      const asked = parts.filter((x) => attempt.parts.includes(x.row.id));
      const identity =
        suite === undefined
          ? ((await asked[0]?.d.identity?.(root, c)) ?? null)
          : await suite.identity(root, c);
      const person = identity === null ? null : this.#p.store().readTx((r) => identityKey(r, identity));
      key = person;
      const allowed = new Map<string, Allowed>();
      const uses = new Map<string, Use>();
      const scopes = scopesIn(slot.tokens);
      const isWanted = (row: Account): boolean => attempt.use === 'read_write' && row.id === attempt.asked;
      for (const { row, d } of asked) {
        const said = async (use: Use): Promise<Allowed> =>
          (await d.granted?.(row, c, scopes, use)) ?? (suite === undefined ? 'yes' : 'unknown');
        let use = useOf(row, attempt);
        let is = await said(use);
        // Writing was taken back at a sign-in that brings back what was lost: the part goes on reading.
        if (is !== 'yes' && use === 'read_write' && !isWanted(row) && !works(row))
          is = await said((use = 'read'));
        allowed.set(row.id, is);
        uses.set(row.id, use);
      }
      const missing = asked.find(({ row }) => (works(row) || isWanted(row)) && allowed.get(row.id) !== 'yes');
      // A sign-in that would take away what works now is not put in force.
      if (missing !== undefined)
        throw new ConnectionError('more_access_needed', { part: missing.d.id, kept: 'yes' });
      const good = asked.find((x) => allowed.get(x.row.id) === 'yes');
      if (good === undefined) throw new ConnectionError('denied_by_owner');
      const proof = await good.d.proof(good.row, c);
      FAULT: fault('proved');
      const passed: Passed = {
        ...{
          slot,
          identity,
          key: person,
          allowed,
          uses,
          lasts: suite === undefined ? good.d.signInLasts : suite.signInLasts,
        },
        open: suite === undefined ? (good.d.entries ?? []).filter((e) => !e.secret).map((e) => e.name) : [],
        ...(registration === undefined ? {} : { registration }),
        proof: shownProof(proof, identity),
      };
      const claim = this.#p.store().readTx((r) => claims(r, rowOf(r, root.id), identity, person));
      if (claim.kind === 'refused') throw new ConnectionError('already_connected', claim.details);
      if (claim.kind !== 'clear') return this.#ask(attempt, passed, claim);
      return await this.#take(attempt, passed);
    } catch (e) {
      await this.#giveBack(attempt.root, {
        ...{ slot, key },
        ...(registration === undefined ? {} : { registration }),
      });
      throw e;
    }
  }

  /** A fresh proof of an account that works, for the one answer that asked for it. */
  async proofOf(d: ConnectionDescriptor, a: Account, c: Credentials): Promise<Proof> {
    return shownProof(await d.proof(a, c), null);
  }

  /** Keeps the new access in memory until the owner has chosen (rule 47). */
  #ask(attempt: Attempt, x: Passed, claim: Claim): SignInAnswer {
    const { clock } = this.#p;
    attempt.phase = 'choice';
    attempt.until = clock.elapsed() + ATTEMPT_MS;
    attempt.ends = clock.now() + ATTEMPT_MS;
    attempt.timer.cancel();
    const { rootId } = attempt;
    attempt.timer = clock.setTimer(ATTEMPT_MS, () => {
      if (this.#attempts.get(rootId) !== attempt) return;
      this.#end(rootId);
      this.#touch(rootId);
    });
    const answer = {
      ...{ status: 'pending_identity' as const, choiceId: newState().slice(0, 22), why: choicesFor(claim) },
      ...{ shown: x.proof.account, until: attempt.ends, choices: ['move', 'keep', 'cancel'] as Choice[] },
      ...(claim.kind === 'elsewhere' ? { takenIn: claim.space } : {}),
    };
    attempt.choice = { ...x, id: answer.choiceId, claim, answer };
    this.#touch(rootId);
    return answer;
  }

  async #choose(
    rootId: string,
    attempt: Attempt | undefined,
    q: { choiceId: string; choice: Choice },
    by: By,
  ): Promise<SignInAnswer> {
    const pending = attempt?.choice;
    const isMine = attempt?.by.deviceId === by.deviceId && pending?.id === q.choiceId;
    if (attempt === undefined || pending === undefined || pending === null || !isMine)
      throw new XinuError('conflict', 'there is nothing to choose any more');
    // It works once, whatever follows.
    attempt.choice = null;
    this.#attempts.delete(rootId);
    attempt.timer.cancel();
    try {
      return await this.#chosen(rootId, attempt, pending, q.choice, by);
    } catch (e) {
      await this.#giveBack(attempt.root, pending);
      throw this.#failed(rootId, attempt, e);
    }
  }
  async #chosen(rootId: string, attempt: Attempt, x: Pending, choice: Choice, by: By): Promise<SignInAnswer> {
    const { claim } = x;
    if (choice === 'cancel') throw new ConnectionError('denied_by_owner');
    if (claim.kind === 'looks_like') {
      const space = choice === 'move' ? claim.space : undefined;
      return this.#take(attempt, x, space);
    }
    if (claim.kind === 'elsewhere') {
      if (choice === 'move') return this.#transfer(attempt, x, claim);
      // The one that exists stays, and the row that was begun goes with the access it was given.
      await this.#removals.forgetNew(rootId);
      return { status: 'connected' };
    }
    if (claim.kind !== 'another') throw new XinuError('conflict', 'there is nothing to choose any more');
    if (choice === 'keep') {
      await this.#giveBack(attempt.root, x);
      return { status: 'connected' };
    }
    const made = this.#p.store().tx((t) => {
      const root = rowOf(t, rootId);
      this.guard(root.space, stateOf(root).service);
      return this.#twin(t, root, attempt.parts);
    });
    const { root, ids, parts, stamp } = made;
    const ofNew = <T>(m: ReadonlyMap<string, T>) => new Map([...m].map(([id, v]) => [ids.get(id) ?? id, v]));
    const other = { ...attempt, by, root, rootId: root.id, parts, stamp };
    try {
      return await this.#take(other, { ...x, allowed: ofNew(x.allowed), uses: ofNew(x.uses) });
    } catch (e) {
      await this.#removals.forgetNew(root.id);
      throw e;
    }
  }

  /** Rows of their own for the account that turned out to be another one, in the same space. */
  #twin(
    t: Tx,
    root: Account,
    parts: readonly string[],
  ): { root: Account; parts: string[]; stamp: Stamp; ids: Map<string, string> } {
    const { clock, newId } = this.#p;
    const ids = new Map<string, string>();
    const made = [root, ...partRows(t, root.id).filter((x) => parts.includes(x.id))].map((from) => {
      const id = newId('acc');
      ids.set(from.id, id);
      const c = stateOf(from);
      const rest = Object.fromEntries(
        Object.entries(from.config).filter(([k]) => !['connection', 'pushedAt'].includes(k)),
      );
      return insertRow(t, clock, {
        ...{ id, space: from.space, kind: from.kind, label: nameOf(from), config: rest },
        connection: {
          ...{ service: c.service, inForce: 0, since: clock.now(), deadlines: [] },
          ...(c.suite === undefined ? {} : { suite: ids.get(root.id) ?? '' }),
        },
      });
    });
    const [first = root, ...others] = made;
    return {
      ...{ root: first, stamp: stampOf(made), ids },
      parts: (others.length === 0 ? [first] : others).map((x) => x.id),
    };
  }

  /** Refuses in words that the app knows. A model provider is never held back (rule 4). */
  guard(space: string, service: string): void {
    // What nobody describes is held to be an account like any other.
    const d = { id: service, group: descriptorNamed(service)?.group ?? ('other' as const) };
    if (d.group === 'models') return;
    for (const g of allGuards()) {
      const reason = g(space, d);
      if (reason !== null) throw new ConnectionError(reason);
    }
  }

  /** Puts new access in force beside the old, and takes the old out (rule 49). */
  async #take(attempt: Attempt, x: Passed, space?: string): Promise<SignInAnswer> {
    const back = await this.#p.bundles.add(attempt.rootId, x.slot, x.registration, (n) =>
      this.#p.store().tx((t) => {
        const root = this.#still(t, attempt);
        // A new account is taken in only while the guards let one in. The same person is not a new one.
        if (x.key !== null && root.identityKey !== x.key) {
          const holder = holderOf(t, x.key);
          if (holder !== null) throw new ConnectionError('already_connected', { accountId: holder.id });
        }
        if (stateOf(root).inForce === 0) this.guard(space ?? root.space, stateOf(root).service);
        return this.#inForce(t, attempt, x, n, space);
      }),
    );
    FAULT: fault('in_force');
    return this.#done(attempt, x, back ?? []);
  }
  #still(t: Tx, attempt: Attempt): Account {
    if (!stillHolds(t, attempt.stamp))
      throw new XinuError('conflict', 'something has changed meanwhile, so nothing was stored');
    return rowOf(t, attempt.rootId);
  }

  async #done(attempt: Attempt, x: Passed, back: readonly string[]): Promise<SignInAnswer> {
    const { rootId } = attempt;
    this.#drop(attempt);
    this.#finished.set(rootId, {
      deviceId: attempt.by.deviceId,
      until: this.#p.clock.elapsed() + ATTEMPT_MS,
    });
    this.#refused.delete(rootId);
    this.#access.forget(rootId);
    // The sign-in holds without this; a start takes out what is left here.
    await this.#p.bundles
      .only(rootId, () => {
        const now = this.#p.store().readTx((r) => findRow(r, rootId));
        return now === null ? null : { slot: stateOf(now).inForce, typed: true };
      })
      .catch((e: unknown) => this.#p.log().error('connections.old_slot', e, { account: rootId }));
    this.#health.catchUp(back);
    return { status: 'connected', proof: x.proof };
  }

  /** In the transaction that puts a slot in force. */
  #inForce(t: Tx, attempt: Attempt, x: Passed, n: number, space?: string): string[] {
    const { clock } = this.#p;
    const root = rowOf(t, attempt.rootId);
    const c = stateOf(root);
    const now = clock.now();
    // Without a name nobody can tell whether it is the same person as before (rule 10).
    const unsure = c.inForce > 0 && (x.key === null || root.identityKey !== x.key);
    const shown = x.identity === null ? undefined : plain(x.identity.shown);
    const { lasts, open } = x;
    const entries = Object.fromEntries(
      Object.entries(x.slot.entries ?? {}).filter(([k]) => open.includes(k)),
    );
    const usedBy = (id: string): { use?: Use | undefined } => {
      const use = x.uses.get(id);
      return use === undefined ? {} : { use: use === 'read' ? undefined : use };
    };
    changeRow(t, clock, root.id, {
      ...{ ends: true, identityKey: x.key, ...(space === undefined ? {} : { space }) },
      ...(unsure ? { binding: root.binding + 1 } : {}),
      ...(shown === undefined || c.named === true ? {} : { label: shown }),
      connection: {
        ...{ inForce: n, reason: undefined, slotsUnknown: undefined, guide: undefined, setupStep: undefined },
        ...{
          lastCheck: now,
          deadlines: deadlinesOf(x.slot.tokens, lasts, now),
          ...(shown === undefined ? {} : { shown }),
        },
        ...(open.length === 0 ? {} : { entries }),
        ...usedBy(root.id),
      },
    });
    if (unsure) {
      this.#p.signals()?.bindingChanged(t, root.id);
      this.#p.grants()?.suspendAccount(t, root.id);
    }
    for (const part of partRows(t, root.id)) {
      const said = x.allowed.get(part.id);
      const moved = space === undefined ? {} : { space };
      if (said === undefined) {
        if (space !== undefined) changeRow(t, clock, part.id, moved);
        continue;
      }
      const yes = said === 'yes';
      changeRow(t, clock, part.id, {
        ...{ ...moved, state: yes ? ('ok' as const) : ('needs_sign_in' as const), ends: true },
        connection: {
          ...{ inForce: yes ? n : stateOf(part).inForce, ...(yes ? usedBy(part.id) : {}) },
          reason: yes ? undefined : said === 'no' ? 'more_access_needed' : 'access_unknown',
        },
      });
    }
    this.#p.audit()?.append(t, {
      kind: 'sign_in',
      body: { account: root.id, service: c.service, by: attempt.by.deviceId },
    });
    return this.#health.working(t, root.id);
  }

  /** The same person is connected in the other space: that connection ends as this one begins (rule 49, "Transfer"). */
  async #transfer(
    attempt: Attempt,
    x: Pending,
    claim: Extract<Claim, { kind: 'elsewhere' }>,
  ): Promise<SignInAnswer> {
    const { rootId } = attempt;
    const back = await this.#p.bundles.add(rootId, x.slot, x.registration, (n) =>
      this.#p.store().tx((t) => {
        this.#still(t, attempt);
        if (!stillHolds(t, claim.stamp)) return null;
        this.#removals.end(t, rowOf(t, claim.holder), true);
        return this.#inForce(t, attempt, x, n);
      }),
    );
    if (back === null) {
      // The other connection was paused or signed in again while the owner thought, so it is asked again.
      const fresh = this.#p.store().readTx((r) => claims(r, rowOf(r, rootId), x.identity, x.key));
      if (fresh.kind === 'refused') throw new ConnectionError('already_connected', fresh.details);
      if (fresh.kind === 'clear') return this.#take(attempt, x);
      this.#attempts.set(rootId, attempt);
      return this.#ask(attempt, x, fresh);
    }
    FAULT: fault('transferred');
    this.#removals.begin(claim.holder);
    return this.#done(attempt, x, back);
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

  #touch(id: string): void {
    this.#p.store().tx((t) => {
      if (findRow(t, id) !== null) changeRow(t, this.#p.clock, id, {});
    });
  }
}
/** One line of plain text each, and short (rule 8). */
const shownProof = (p: Proof, i: Identity | null): Proof => ({
  account: plain(i?.shown ?? p.account),
  item: plain(p.item, PROOF_LETTERS),
});
/** What a service with one key asks for. */
const ONE_KEY: Entry = { name: 'key', label: 'Key', secret: true };
const works = (a: Account): boolean => a.state === 'ok' && stateOf(a).inForce > 0;
/** More access is for the one row that needs it, and stays where it was given before (rule 44). */
const useOf = (row: Account, { use, asked }: { use: Use; asked: string }): Use =>
  stateOf(row).use ?? (row.id === asked ? use : 'read');
