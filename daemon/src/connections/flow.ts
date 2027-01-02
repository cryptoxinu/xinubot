import { defineFaultPoints, fault } from '../engine/fault.ts';
import { XinuError } from '../errors.ts';
import { untyped } from './bundle.ts';
import { claims } from './choice.ts';
import { Attempts, type Attempt, type By, type Passed } from './attempt.ts';
import { Choosing } from './choosing.ts';
import { Taking } from './take.ts';
import type { Guides } from './guides.ts';
import type { Health } from './health.ts';
import { identityKey, madeFor, claimsOf, plain } from './identity.ts';
import {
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
import type { Parts } from './parts.ts';
import { beginning, descriptorOf, guideOf, hasNoKey, suiteOf } from './registry.ts';
import { type Access, draftOf, serviceOf } from './renewal.ts';
import { Registrations, entersItself, waysBack } from './registrations.ts';
import type { Removals } from './remove.ts';
import {
  allRows,
  changeRow,
  findRow,
  isRoot,
  partRows,
  rootOf,
  rowOf,
  stampOf,
  stateOf,
  stillHolds,
} from './rows.ts';
import type {
  Account,
  Allowed,
  Choice,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Entry,
  Identity,
  OAuthRequest,
  OAuthStart,
  Proof,
  Questions,
  Redirect,
  SignInAnswer,
  Slot,
  Suite,
  Use,
} from './types.ts';

const PROOF_LETTERS = 80;
/**
 * What an app says in the place of an error when its window was closed and no answer came. Nobody knows why: the owner
 * changed their mind, or the page showed an error that leads nowhere. So no reason is written down.
 */
const WINDOW_CLOSED = 'closed';
FAULT: defineFaultPoints('connections.flow', [...['exchanged', 'proved', 'sign_in_signed']]);

/** What a sign-in is for: the row with the bundle, and the rows that it asks for. */
interface Target {
  root: Account;
  suite: Suite | undefined;
  parts: { row: Account; d: ConnectionDescriptor }[];
}
export type FinishRequest =
  | { state: string; code: string; iss?: string }
  | { state: string; error: string }
  | { choiceId: string; choice: Choice };

/** Signs an account in, from the first address to the bundle in force (rules 5 to 12, 43, 44 and 46 to 49). */
export class Flow {
  readonly #p: Parts;
  readonly #access: Access;
  readonly #guides: Guides;
  readonly attempts: Attempts;
  readonly taking: Taking;
  readonly #choosing: Choosing;
  readonly #registrations: Registrations;

  constructor(p: Parts, o: { access: Access; health: Health; removals: Removals; guides: Guides }) {
    this.#p = p;
    [this.#access, this.#guides] = [o.access, o.guides];
    this.#registrations = new Registrations(p);
    this.attempts = new Attempts(p, o.removals.sharing);
    this.taking = new Taking(p, { ...o, attempts: this.attempts });
    this.#choosing = new Choosing(p, { ...o, attempts: this.attempts, taking: this.taking });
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
      if (id !== undefined && !this.attempts.isRefused(root.id, id)) return registration;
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

  /** Whether this program enters itself there: as the service wants it, or since our own document is not as it was. */
  async #registers({ client }: OAuthRequest): Promise<boolean> {
    if (client?.kind !== 'metadata_document') return client?.kind === 'dynamic';
    return client.isOurs === true && !(await this.#p.document.isPublished(client.url));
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
    const isRefused = (id: string): boolean => this.attempts.isRefused(root.id, id);
    // The service does not know it any more, so this program goes there anew. Only a guide stores an app of the owner,
    // and it does so where the service wants one: whatever else is stored was entered by this program itself, also in
    // the place of its document. What works goes on with the old one until the new sign-in is in force.
    if (entersItself(q) && isRefused(registration?.['client_id'] ?? '')) registration = undefined;
    if (registration === undefined && (await this.#registers(q))) {
      const enter = async (): Promise<Record<string, string>> => {
        const { register: address } = await this.#access.endpointsOf(q);
        if (address === undefined)
          throw new ConnectionError(q.client?.kind === 'dynamic' ? 'not_supported' : 'client_not_accepted');
        return register(this.#p.ask, address, waysBack(q, redirect.kind));
      };
      registration = await this.#registrations.of(q, redirect.kind, { enter, isRefused });
      if (q.client?.kind === 'metadata_document')
        this.#p.log().info('connections.instead_of_document', { account: root.id });
    }
    if (registration === undefined && q.client?.kind !== 'metadata_document') {
      if (guide !== undefined) this.#guides.begin(root.id, guide);
      throw new ConnectionError('setup_incomplete', { accountId: root.id });
    }
    if (registration !== undefined && (await this.#guides.isTurnedAway(root.id, guide, registration)))
      throw new ConnectionError('client_not_accepted', { accountId: root.id });
    const client = await this.#access.clientOf(q, registration);
    const secret = { state: newState(), verifier: newVerifier(), redirect: redirectAddress(q, redirect) };
    // The row again: it may be going since.
    const stamp = this.#p.store().readTx((r) => {
      const now = [root.id, ...parts.map((x) => x.row.id)].map((id) => rowOf(r, id));
      if (now.some((x) => x.state === 'removing')) throw new XinuError('conflict', 'it is being removed');
      return stampOf(now);
    });
    const attempt = this.attempts.begin(root.id, {
      ...{ by, root, asked: accountId, parts: parts.map((x) => x.row.id), stamp, use, q, client, secret },
      phase: 'consent',
      ...(registration === undefined ? {} : { registration }),
      ...(guide === undefined ? {} : { guide }),
    });
    attempt.start = {
      url: consentAddress(client, q, secret),
      ...{ state: secret.state, expiresAt: attempt.ends, show: 'open' },
    };
    this.attempts.touch(root.id);
    return attempt.start;
  }

  async finish(accountId: string, q: FinishRequest, by: By): Promise<SignInAnswer> {
    const root = this.#p.store().readTx((r) => rootOf(r, rowOf(r, accountId)));
    if ('choiceId' in q) {
      const { attempt, pending } = this.#choosing.claimed(root.id, q.choiceId, by);
      try {
        if (q.choice !== 'cancel') await this.#mustStillWork(attempt, pending);
        return await this.#choosing.chosen(attempt, pending, q.choice, by);
      } catch (e) {
        await this.attempts.cameToNothing(attempt, pending);
        throw this.#failed(root.id, attempt, e);
      } finally {
        this.attempts.over(attempt);
      }
    }
    const attempt = this.attempts.of(root.id);
    const secret = attempt?.secret;
    if (attempt === undefined || secret?.state !== q.state || attempt.until <= this.#p.clock.elapsed())
      throw new XinuError(
        'conflict',
        'this sign-in is over',
        this.attempts.finishedBy(root.id) === null ? {} : { reason: 'finished' },
      );
    if ('error' in q && q.error === WINDOW_CLOSED) {
      this.attempts.end(root.id);
      this.attempts.touch(root.id);
      throw new XinuError('conflict', 'this sign-in is over');
    }
    // One answer, whatever it is: the first one wins and a repeated one finds nothing.
    this.attempts.answered(attempt);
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
      const slot: Slot = { tokens, ...(await this.#keptOf(root)) };
      return await this.#settle(attempt, slot, registration);
    } catch (e) {
      this.attempts.drop(attempt);
      throw this.#failed(root.id, attempt, e);
    } finally {
      this.attempts.over(attempt);
    }
  }

  /** The owner has signed for the service that a new sign-in waits for: now it is stored and works (L36 rule 34). */
  async signed(rootId: string): Promise<void> {
    const { attempt, staged } = this.attempts.signed(rootId);
    FAULT: fault('sign_in_signed');
    try {
      await this.#mustStillWork(attempt, staged);
      await this.#choosing.signed(attempt, staged);
    } catch (e) {
      await this.attempts.wasNotStored(attempt, staged);
      throw this.#failed(rootId, attempt, e);
    } finally {
      this.attempts.over(attempt);
    }
  }
  /** Whether access waits here for the signature. It works, or nothing is said and nobody can sign for it any more. */
  async isStaged(rootId: string): Promise<boolean> {
    const waits = this.attempts.stagedOf(rootId);
    if (waits === null) return false;
    try {
      await this.#mustStillWork(waits.attempt, waits.staged);
    } catch (e) {
      // It may have been signed or given up meanwhile, and whoever did that knows what became of it.
      if (this.attempts.stagedOf(rootId)?.staged === waits.staged) this.attempts.end(rootId);
      throw this.#failed(rootId, waits.attempt, e);
    }
    return true;
  }

  /**
   * Another access of the same program was ended at the service since this one was shown to work, and many services end
   * all of them then. So it is tried by a real call before anybody says that it works.
   */
  async #mustStillWork(attempt: Attempt, x: Passed): Promise<void> {
    while (await this.attempts.sharing.isInDoubt(attempt)) {
      const { parts } = await this.#targetOf(attempt.rootId);
      const good = parts.find(({ row }) => x.allowed.get(row.id) === 'yes');
      if (good === undefined) throw new ConnectionError('denied_by_owner');
      const { tokens } = x.slot;
      const isOver = tokens?.lasts !== undefined && tokens.at + tokens.lasts <= this.#p.clock.now();
      try {
        if (isOver && attempt.client !== null)
          x.slot.tokens = await this.#p.tokens.renew(attempt.client, attempt.q, tokens);
        await good.d.proof(good.row, draftOf(x.slot), x.identity);
      } catch (e) {
        const reason = reasonOf(e);
        x.hasEnded = reason === 'expired' || reason === 'revoked';
        throw e;
      }
    }
  }

  /** What goes along with a sign-in: values that were kept when the row was made, or that the sign-in before had. */
  async #keptOf(root: Account): Promise<Pick<Slot, 'entries'>> {
    const { keeps = [] } = (await descriptorOf(root)) ?? {};
    if (keeps.length === 0) return {};
    const { entered = {}, slots } = await this.#p.bundles.read(root.id);
    const known = { ...slots[stateOf(root).inForce]?.entries, ...entered };
    return { entries: Object.fromEntries(Object.entries(known).filter(([name]) => keeps.includes(name))) };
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
      this.attempts.refuse(rootId, attempt.client.id);
    }
    this.#p.store().tx((t) => {
      const root = findRow(t, rootId);
      if (root === null || !stillHolds(t, new Map([[rootId, attempt.stamp.get(rootId) ?? -1]]))) return;
      const { leadsTo } = e instanceof ConnectionError ? (e.details ?? {}) : {};
      const to = typeof leadsTo === 'string' ? leadsTo : undefined;
      if (root.state !== 'ok') changeRow(t, this.#p.clock, rootId, { connection: { reason, leadsTo: to } });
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
    const d = target.parts[0]?.d;
    const asks = d === undefined ? undefined : beginning(d, root);
    const { entered = {}, slots } = await this.#p.bundles.read(root.id);
    const wanted = d !== undefined && hasNoKey(d) ? [] : (d?.entries ?? [ONE_KEY]);
    const before = slots[stateOf(root).inForce]?.entries ?? {};
    const given = Object.fromEntries(
      wanted.flatMap((x) => {
        const value = entered[x.name] ?? before[x.name] ?? x.default;
        return value === undefined ? [] : [[x.name, value]];
      }),
    );
    if (wanted.some((x) => x.optional !== true && given[x.name] === undefined))
      throw new ConnectionError('key_missing');
    const attempt = this.attempts.begin(root.id, {
      ...{ by, root, asked: root.id, parts: [root.id], stamp: stampOf([root]), use: 'read', q: {} },
      ...{ client: null, secret: null, phase: 'exchange' },
    });
    try {
      return await this.#settle(attempt, { entries: given }, undefined, asks);
    } catch (e) {
      this.attempts.drop(attempt);
      const met = reasonOf(e);
      // What was typed and refused is not kept. These say nothing about it.
      if (met === null || !SAYS_NOTHING_OF_THE_KEY.has(met))
        await this.#p.bundles
          .change(root.id, untyped)
          .catch((x: unknown) => this.#p.log().error('connections.entered', x, { account: root.id }));
      const refused = met === 'expired' || met === 'revoked' || met === 'client_not_accepted';
      throw this.#failed(root.id, attempt, refused ? new ConnectionError('key_rejected') : e);
    } finally {
      this.attempts.over(attempt);
    }
  }

  /** New access in memory: who it is, what it may do, and that it works. Only then anything is stored (rule 49). */
  async #settle(
    attempt: Attempt,
    slot: Slot,
    registration: Record<string, string> | undefined,
    asks?: Questions,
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
        // Without an answer of its own: that a service alone can be read, the proof shows. Writing is never guessed.
        const ifSilent = (use: Use): Allowed =>
          suite === undefined && (use === 'read' || d.signIn !== 'oauth') ? 'yes' : 'unknown';
        const said = async (use: Use): Promise<Allowed> =>
          (await d.granted?.(row, c, scopes, use)) ?? ifSilent(use);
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
      const proof = await (asks ?? good.d).proof(good.row, c, identity);
      FAULT: fault('proved');
      const passed: Passed = {
        at: this.#p.clock.now(),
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
        ...{ proof: shownProof(proof, identity), keep: proof.keep },
      };
      await this.#mustStillWork(attempt, passed);
      const claim = this.#p.store().readTx((r) => claims(r, rowOf(r, root.id), identity, person));
      if (claim.kind === 'refused') throw new ConnectionError('already_connected', claim.details);
      if (claim.kind !== 'clear') return this.attempts.ask(attempt, passed, claim);
      return await this.taking.take(attempt, passed);
    } catch (e) {
      await this.attempts.cameToNothing(attempt, {
        ...{ slot, key },
        ...(registration === undefined ? {} : { registration }),
      });
      throw e;
    }
  }

  /** A fresh proof of an account that works, for the one answer that asked for it. */
  async proofOf(d: Pick<Questions, 'proof'>, a: Account, c: Credentials): Promise<Proof> {
    const proof = await d.proof(a, c);
    const { keep } = proof;
    if (keep !== undefined) this.#p.store().tx(keep);
    return shownProof(proof, null);
  }
}
/** One line of plain text each, and short (rule 8). */
const shownProof = (p: Proof, i: Identity | null): Proof => ({
  account: plain(i?.shown ?? p.account),
  item: plain(p.item, PROOF_LETTERS),
});
/** What a service with one key asks for. */
const ONE_KEY: Entry = { name: 'key', label: 'Key', secret: true };
const SAYS_NOTHING_OF_THE_KEY: ReadonlySet<ConnectionReason> = new Set([
  ...(['server_unreachable', 'no_server', 'moved', 'bad_answer', 'folder_closed'] as const),
  'turned_away',
  // Something is to be added to it, such as the server of an address that does not tell it.
  'key_missing',
  // It wants a sign-in as well, and the values go along with that.
  'setup_incomplete',
]);
const works = (a: Account): boolean => a.state === 'ok' && stateOf(a).inForce > 0;
/** More access is for the one row that needs it, and stays where it was given before (rule 44). */
const useOf = (row: Account, { use, asked }: { use: Use; asked: string }): Use =>
  stateOf(row).use ?? (row.id === asked ? use : 'read');
