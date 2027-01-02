import type {
  AccountAnswer,
  AccountRequest,
  AccountsAnswer,
  ConnectionView,
  ServiceView,
  SetupRow,
} from '@xinu/proto';
import { putNotice } from '../engine/health.ts';
import type { Reader } from '../engine/rows.ts';
import { SPACES } from '../bots/names.ts';
import { XinuError } from '../errors.ts';
import { type Tx, openOf } from '../store/index.ts';
import type { Bundles } from './bundle.ts';
import { type Calls, Ended, credentialsFor } from './calls.ts';
import { isOpen, mayPush, settleCards } from './cards.ts';
import { type Guides, openGuide } from './guides.ts';
import type { Health } from './health.ts';
import { bundleForgotten, leftBundles } from './leftover.ts';
import type { By } from './attempt.ts';
import type { FinishRequest, Flow } from './flow.ts';
import { ConnectionError } from './oauth.ts';
import { nameables } from './names.ts';
import { anyOver, endOffersOf, offerNamed, settleOffers } from './offers.ts';
import type { Parts } from './parts.ts';
import type { Pauses } from './pause.ts';
import {
  beginWith,
  beginning,
  descriptorNamed,
  descriptorNow,
  descriptorOf,
  hasNoKey,
  partsOf,
  suiteOf,
} from './registry.ts';
import type { Access } from './renewal.ts';
import type { Removals } from './remove.ts';
import { heldBack } from './take.ts';
import { type Tells, Turns } from './turns.ts';
import {
  allRows,
  changeRow,
  deleteRow,
  findRow,
  insertRow,
  isRoot,
  isUnfinished,
  mustBeSignIn,
  partRows,
  rootOf,
  rowOf,
  stateOf,
} from './rows.ts';
import type {
  Account,
  AskService,
  Begun,
  ConnectionDescriptor,
  ConnectionReason,
  ConnectionState,
  Credentials,
  GuideAnswer,
  OAuthStart,
  Proof,
  Redirect,
  SignInAnswer,
  Use,
} from './types.ts';
import { NOTHING_KNOWN, type Views, wordOf } from './views.ts';
import { forgotten, nameOf, removeByOf } from './words.ts';

const MINUTE = 60_000;
/** A row that never worked goes after this time. */
const UNFINISHED_MS = 7 * 24 * 60 * MINUTE;
/** As many as the largest workspace of Slack has here: one that is left out could never be closed to bots. */
const MOST_CHOICES = 2000;
const CHOICE_TEXT = 200;

/** Why `use` refuses a binding that is not in force any more. */
export const OTHER_ACCOUNT = { reason: 'other_account' } as const;

/** What a model may know of an account (rule 30). */
export interface KnownAccount {
  id: string;
  service: string;
  space: string;
  label: string;
  state: string;
}
/** One connection as the bots of its space may hear of it. */
export interface ConnectionInSpace {
  /** What the owner calls the service. */
  name: string;
  /** The name that the owner gave this connection. One that came from the service is not told. */
  called?: string;
  view: ConnectionView;
  /** Its sign-in card is open. */
  asked: boolean;
}
export interface SignInParts {
  access: Access;
  bundles: Bundles;
  calls: Calls;
  flow: Flow;
  guides: Guides;
  health: Health;
  pauses: Pauses;
  removals: Removals;
  views: Views;
}

/** The port `connections`: what the routes and the connectors use of this folder. */
export class Connections {
  readonly #p: Parts;
  readonly #o: SignInParts;
  readonly #turns: Turns;
  #repair: Promise<void> | null = null;

  constructor(p: Parts, o: SignInParts) {
    [this.#p, this.#o] = [p, o];
    this.#turns = new Turns(p.clock);
  }

  // For connectors.

  /** One request to a service through the guarded way out, for what a suite or a descriptor reads. */
  get ask(): AskService {
    return this.#p.ask;
  }

  /** Where our own document is published, for a server that knows programs by theirs (rule 37). */
  get document(): string | null {
    return this.#p.document.address;
  }

  /** At a stop of the daemon accounts can be used until `over` has settled. It is asked once, as the stop begins. */
  lastsUntil(over: () => Promise<unknown>): void {
    this.#o.calls.waitsFor(over);
  }

  /**
   * One piece of work of a connector at a service. `space`: that of the bot, and an account of another one is not there
   * for it. A pause or a removal ends the signal, and nothing begins after it. `whose`: the binding of the
   * account, or of its suite, when the work was looked at, or the very sign-in (`signInOf`). Once somebody else may have
   * signed in, or for a sign-in anybody at all, the work gets no token and no key any more, so nothing of the one before
   * goes out to them.
   */
  async use<T>(
    accountId: string,
    space: string,
    fn: (c: Credentials, signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
    whose?: number | string,
  ): Promise<T> {
    const look = (): string[] =>
      this.#p.store().readTx((r) => {
        const a = findRow(r, accountId);
        if (a === null || a.space !== space) throw new XinuError('not_found', 'there is no such account');
        const root = rootOf(r, a);
        if (typeof whose === 'string') mustBeSignIn(r, a, whose);
        else if (whose !== undefined && root.binding !== whose)
          throw new XinuError('superseded', 'somebody else may have signed in since', OTHER_ACCOUNT);
        return [...new Set([a.id, root.id])];
      });
    const ids = look();
    const work = async (s: AbortSignal): Promise<T> => {
      const read = (): Promise<Credentials> => this.#o.access.credentials(accountId);
      const c = await credentialsFor(s, read, whose === undefined ? undefined : look);
      // The stop can have come with the credentials.
      if (s.aborted) throw new Ended();
      return fn(c, s);
    };
    return this.#o.calls.run(ids, work, signal);
  }
  /**
   * Before each request to a service that counts them: all parts of one sign-in share a queue of 60 a minute (rule 56).
   * `tells` hears of a wait.
   */
  turn(accountId: string, signal: AbortSignal, tells?: Tells): Promise<void> {
    return this.#turns.next(this.#rootId(accountId), signal, tells);
  }
  /** The service said "later": nothing of this sign-in goes out for so long. */
  quiet(accountId: string, ms: number): void {
    this.#turns.quiet(this.#rootId(accountId), ms);
  }
  /**
   * A connector never writes a state; it says what it met (rule 19). `detail` is of the connector and names no person.
   * `slot`: `inForce` of the root when the work began, so that a late "no" to an old key says nothing of the new one.
   * Without it the service is asked once where nothing can be renewed.
   */
  reportFailure(accountId: string, reason: ConnectionReason, detail?: string, slot?: number): void {
    this.#p
      .log()
      .info('connections.met', { account: accountId, reason, ...(detail === undefined ? {} : { detail }) });
    this.#o.health.report(accountId, reason, slot);
  }
  /** After a poll that worked. It is written at most once a minute. */
  noteSync(accountId: string): void {
    const { clock } = this.#p;
    this.#p.store().tx((t) => {
      const a = findRow(t, accountId);
      if (a === null || clock.now() - (stateOf(a).lastSync ?? 0) < MINUTE) return;
      changeRow(t, clock, accountId, { connection: { lastSync: clock.now() } });
    });
  }
  /** What a tool may show of the accounts of one space. */
  known(r: Reader, space: string): KnownAccount[] {
    return allRows(r)
      .filter((a) => a.space === space && a.connection !== null && suiteOf(stateOf(a).service) === undefined)
      .map((a) => ({
        ...{ id: a.id, service: stateOf(a).service, space, label: a.label, state: wordOf(a, rootOf(r, a)) },
      }));
  }
  /**
   * The connections of one space, as `GET /accounts` shows them (rule 57). Another space is not mentioned. `bot`: whom it is
   * told to; null where code asks for itself.
   */
  inSpace(r: Reader, space: string, bot: string | null): ConnectionInSpace[] {
    return (
      allRows(r)
        .filter((a) => a.space === space && a.connection !== null && isRoot(a))
        // Of an account that it may not use a bot does not even learn that it is there.
        .filter((a) => bot === null || descriptorNow(a)?.mayUse?.(r, a, bot) !== false)
        .map((a) => ({
          ...{ name: nameOf(a), view: this.#o.views.one(r, a, NOTHING_KNOWN, '') },
          ...(stateOf(a).named === true ? { called: a.label } : {}),
          asked: isOpen(r, stateOf(a).told?.card ?? null),
        }))
    );
  }
  services(r: Reader): ServiceView[] {
    return this.#o.views.services(r);
  }
  /** For code that answers the owner itself: the card that opens the service which this message of theirs names (rule 58). */
  offer(t: Tx, by: { runId: string; messageId: string }, service: string): 'made' | 'stands' | null {
    const one = nameables(this.services(t)).find((n) => n.id === service);
    if (one === undefined) return null;
    return offerNamed(t, this.#p.clock, { ...by, service: one }, (space, id) => heldBack(space, id) !== null);
  }
  /** In the transaction that takes a service away. */
  endOffersOf(t: Tx, service: string): void {
    endOffersOf(t, service);
  }
  /** Offers of bots that nobody took in time. Nothing is written while there is none. */
  endOffers(): void {
    const { clock } = this.#p;
    if (this.#p.store().readTx((r) => anyOver(r, clock)))
      this.#p.store().tx((t) => {
        settleOffers(t, clock);
      });
  }
  /** For the sender of pushes: one for each connection in a day (rule 20). */
  mayPush(t: Tx, cardId: string): boolean {
    return mayPush(t, this.#p.clock, cardId);
  }
  setupRow(r: Reader): SetupRow {
    return this.#o.views.setupRow(r);
  }

  // For the routes.

  async list(deviceId: string, choicesOf?: string, conversation?: string): Promise<AccountsAnswer> {
    const { views } = this.#o;
    const store = this.#p.store();
    const rows = store.readTx(allRows);
    const known = await views.describe(rows);
    const read = store.readTx((r) => ({
      accounts: views.accounts(r, known, deviceId),
      services: views.services(r),
    }));
    if (choicesOf === undefined) return read;
    const a = rows.find((x) => x.id === choicesOf);
    if (a === undefined) throw new XinuError('not_found', 'there is no such account');
    const found = (await known.descriptors.get(a.id)?.choices?.(a, conversation)) ?? [];
    const all = Array.isArray(found) ? found : found.choices;
    const cut = all.length > MOST_CHOICES || (!Array.isArray(found) && found.incomplete);
    const choices = all
      .slice(0, MOST_CHOICES)
      .map((choice) => ({ ...choice, title: choice.title.slice(0, CHOICE_TEXT) }));
    return { ...read, choices, ...(cut ? { choicesIncomplete: true } : {}) };
  }

  /** Before the transaction of the route: what has to be looked at is looked at, and nothing is stored. */
  async prepare(q: AccountRequest): Promise<Begun | null> {
    const { definition = null, service, space, label, parts, suite } = q;
    checkSpace(space);
    if (definition === null) {
      if (suite !== undefined || suiteOf(service) !== undefined) return null;
    } else if (parts !== undefined || suite !== undefined)
      throw new XinuError('invalid_argument', 'what is described by hand has no parts', {
        field: 'definition',
      });
    this.#o.flow.taking.guard(space, service);
    return beginWith(definition, { service, space, ...(label === undefined ? {} : { label }) });
  }
  #beginWith(t: Tx, b: Begun, q: AccountRequest): string {
    const { clock, newId } = this.#p;
    const kind = descriptorNamed(b.service)?.accountKind;
    if (kind === undefined) throw new XinuError('not_found', 'there is no such service');
    this.#o.flow.taking.guard(q.space, b.service);
    const a = insertRow(t, clock, {
      ...{ id: newId('acc'), space: q.space, kind, label: b.label, config: b.config },
      connection: { service: b.service, inForce: 0, since: clock.now(), deadlines: [], named: true },
    });
    b.made(t, a);
    return a.id;
  }

  /** What was prepared for a second row is not needed: the first one goes on. */
  #putBack(b: Begun, id: string): void {
    b.undo().catch((e: unknown) => this.#p.log().error('connections.put_back', e, { account: id }));
  }

  /** The rows of a new connection, in the transaction of the route. `label`: a name that the owner gave. */
  create(t: Tx, q: AccountRequest, begun: Begun | null = null): string[] {
    const { service, space, parts, suite } = q;
    if (begun !== null) {
      this.#o.flow.taking.guard(space, service);
      // An address that was typed by hand is another server each time. A service of the list is one try (R-576).
      const open = (q.definition ?? null) === null ? this.#unfinished(t, q) : null;
      if (open === null) return [this.#beginWith(t, begun, q)];
      openOf(t).afterCommit.push(() => this.#putBack(begun, open.id));
      return [open.id];
    }
    checkSpace(space);
    if (suite !== undefined) return this.#addPart(t, rowOf(t, suite), service, space);
    this.#o.flow.taking.guard(space, service);
    const whole = suiteOf(service);
    if (whole === undefined) {
      const d = descriptorNamed(service);
      if (d === undefined || d.suite !== undefined)
        throw new XinuError('not_found', 'there is no such service', { reason: 'not_supported' });
      return [(this.#unfinished(t, q) ?? this.#begin(t, d.accountKind, d.name, q, { service }, d)).id];
    }
    const all = partsOf(service);
    const wanted = parts === undefined ? all : all.filter((d) => parts.includes(d.id));
    if (wanted.length === 0 || (parts !== undefined && wanted.length !== new Set(parts).size))
      throw new XinuError('invalid_argument', 'this service has no such part', { field: 'parts' });
    const open = this.#unfinished(t, q);
    const root = open ?? this.#begin(t, 'suite', whole.name, q, { service });
    // What is asked for now counts, and not what was asked for in the try before.
    const before = new Map(partRows(t, root.id).map((x) => [stateOf(x).service, x]));
    for (const [id, x] of before) if (!wanted.some((d) => d.id === id)) deleteRow(t, x);
    const made = wanted.map(
      (d) =>
        before.get(d.id) ??
        this.#begin(t, d.accountKind, d.name, { space }, { service: d.id, suite: root.id }, d),
    );
    return [root.id, ...made.map((x) => x.id)];
  }
  /** One try for each service and space: whoever starts again goes on with the one that nobody finished (rule 26). */
  #unfinished(t: Tx, { service, space, label }: AccountRequest): Account | null {
    const open = allRows(t).find(
      (a) => a.connection?.service === service && a.space === space && isRoot(a) && isUnfinished(a),
    );
    if (open === undefined) return null;
    const named = label === undefined ? {} : { label, connection: { named: true as const } };
    return changeRow(t, this.#p.clock, open.id, named);
  }
  #addPart(t: Tx, root: Account, service: string, space: string): string[] {
    const d = partsOf(stateOf(root).service).find((x) => x.id === service);
    if (d === undefined || root.space !== space)
      throw new XinuError('invalid_argument', 'this service has no such part', { field: 'service' });
    if (root.state === 'removing') throw new XinuError('conflict', 'it is being removed');
    const known = partRows(t, root.id).find((x) => stateOf(x).service === service);
    if (known !== undefined)
      throw new XinuError('conflict', 'this part is there already', { accountId: known.id });
    const made = this.#begin(t, d.accountKind, d.name, { space }, { service, suite: root.id }, d);
    changeRow(t, this.#p.clock, root.id, {});
    return [root.id, made.id];
  }
  #begin(
    t: Tx,
    kind: string,
    name: string,
    { space, label }: { space: string; label?: string },
    c: Pick<ConnectionState, 'service' | 'suite'>,
    d?: ConnectionDescriptor,
  ): Account {
    const { clock, newId } = this.#p;
    const id = newId('acc');
    return insertRow(t, clock, {
      ...{ id, space, kind, label: label ?? name, config: d?.config?.(id) ?? {} },
      connection: {
        ...{ ...c, inForce: 0, since: clock.now(), deadlines: [] },
        ...(label === undefined ? {} : { named: true as const }),
      },
    });
  }
  /** After the rows are there: a service that needs a set-up first opens its guide. */
  async begun([first = '']: readonly string[]): Promise<void> {
    const guide = await this.#o.flow.needsGuide(first);
    if (guide !== null) this.#o.guides.begin(first, guide);
    else this.#o.guides.drop(first);
  }
  /** Of a suite its own row, in which its parts stand. */
  show(r: Reader, ids: readonly string[], deviceId: string): AccountAnswer {
    const rows = ids.flatMap((id) => findRow(r, id) ?? []).filter(isRoot);
    return { accounts: rows.map((a) => this.#o.views.one(r, a, NOTHING_KNOWN, deviceId)) };
  }

  generationOf(id: string): number {
    return this.#p.store().readTx((r) => rowOf(r, id)).generation;
  }
  /** An account, or a service that the owner has signed and connected nothing with. */
  remove(t: Tx, id: string): void {
    const service = findRow(t, id) === null ? descriptorNamed(id) : undefined;
    if (service?.drop !== undefined) {
      if (allRows(t).some((a) => a.connection?.service === id))
        throw new XinuError('conflict', 'an account works with this service');
      service.drop(t);
      this.#p.audit()?.append(t, { kind: 'sign_in', body: { service: id, removed: true } });
      return;
    }
    const root = rootOf(t, rowOf(t, id));
    this.#o.removals.remove(t, id);
    if (rowOf(t, root.id).state === 'removing') this.#o.flow.attempts.endAfter(t, root.id);
  }
  /** The owner has signed for the service that a new sign-in of this account waits for (L36 rule 34). */
  signed(id: string): Promise<void> {
    return this.#o.flow.signed(this.#rootId(id));
  }
  /**
   * Another process kept what this sign-in brought in its memory alone, and it is gone. What was not given back is
   * still there at the service, where only the owner can end it now. Whoever takes the note of it away calls this in
   * the same transaction. A row that is removed needs no such call: it says so when it goes.
   */
  cutOff(t: Tx, id: string): void {
    const a = rowOf(t, id);
    const { staged } = stateOf(a);
    const isLeft = staged !== undefined && staged.ended !== true && descriptorNow(a)?.signIn === 'oauth';
    if (isLeft) this.#tellForgotten(t, a);
  }
  pause(t: Tx, id: string): void {
    this.#o.pauses.pause(t, id);
  }
  stopped(id: string): Promise<void> {
    return this.#o.pauses.stopped(id);
  }

  /** Whether a sign-in of this row, which is no part, is under way in this process and has access. */
  isUnderWay(rootId: string): boolean {
    return this.#o.flow.attempts.sharing.holds(rootId);
  }

  async start(id: string, q: { redirect: Redirect; use?: Use }, by: By): Promise<OAuthStart> {
    const root = this.#p.store().readTx((r) => rootOf(r, rowOf(r, id)));
    // Its note is all that is left of access that may still be at the service, and a new sign-in would write over it.
    if (stateOf(root).staged !== undefined && !this.isUnderWay(root.id))
      throw new XinuError('conflict', 'the last sign-in was cut off and is being put in order. Try again');
    return this.#o.flow.start(id, q, by);
  }
  finish(id: string, q: FinishRequest, by: By): Promise<SignInAnswer> {
    return this.#o.flow.finish(id, q, by);
  }
  /** On the page of the service itself, which the owner sees in the view. There is nothing to come back to. */
  async openPage(id: string): Promise<SignInAnswer> {
    const a = this.#p.store().readTx((r) => rowOf(r, id));
    if (a.state === 'removing') throw new XinuError('conflict', 'it is being removed');
    const d = await descriptorOf(a);
    if (d?.page === undefined) throw new XinuError('invalid_argument', 'a sign-in names its way back');
    if (a.paused) throw new XinuError('paused', 'the owner has paused this account');
    if (stateOf(a).inForce === 0) this.#o.flow.taking.guard(a.space, stateOf(a).service);
    return { status: 'on_page', ...(await d.page.open(a)) };
  }
  /** The present state of an operation that is asked for again (rule 48). Nothing runs a second time. */
  presentStart(id: string, deviceId: string): OAuthStart {
    return this.#o.flow.attempts.presentStart(this.#rootId(id), deviceId);
  }
  presentFinish(id: string, deviceId: string): SignInAnswer {
    return this.#o.flow.attempts.presentFinish(this.#rootId(id), deviceId);
  }
  /** A page that is still opening is waited for: a browser that has to start takes longer than one request lasts. */
  async presentAny(id: string, deviceId: string): Promise<OAuthStart | SignInAnswer | GuideAnswer> {
    const root = this.#p.store().readTx((r) => rootOf(r, rowOf(r, id)));
    const page = descriptorNow(root)?.page;
    if (page !== undefined) {
      const waits = await page.now(root);
      if (waits !== null) return { status: 'on_page', ...waits };
      if (root.state === 'ok') return { status: 'connected' };
      throw new XinuError('conflict', 'this sign-in is over');
    }
    const open = openGuide(root);
    if (open !== null)
      return { status: 'step', step: { guide: open.guide.id, n: open.at + 1, of: open.guide.steps.length } };
    return this.#o.flow.attempts.isOpen(root.id, deviceId)
      ? this.presentStart(id, deviceId)
      : this.presentFinish(id, deviceId);
  }
  #rootId(id: string): string {
    return this.#p.store().readTx((r) => rootOf(r, rowOf(r, id))).id;
  }

  /**
   * "Check now", a step of a guide, or values that were just typed: whichever this row waits for. `use`: only to read
   * from now on, which holds at once, whatever the service says after it.
   */
  async check(id: string, by: By, use?: Use): Promise<SignInAnswer | GuideAnswer> {
    if (use === 'read') this.#onlyRead(id);
    const [a, root] = this.#p.store().readTx((r) => {
      const row = rowOf(r, id);
      return [row, rootOf(r, row)] as const;
    });
    if (a.state === 'removing' || root.state === 'removing')
      throw new XinuError('conflict', 'it is being removed');
    if (openGuide(root) !== null) return this.#o.guides.advance(root.id);
    const d = await descriptorOf(a);
    if (d !== null && hasNoKey(d) && stateOf(a).inForce === 0) return this.#o.flow.tryEntered(root, by);
    const { entered } = d?.signIn === 'key' ? await this.#o.bundles.read(root.id) : {};
    if (entered !== undefined) return this.#o.flow.tryEntered(root, by);
    // It works, and only the signature is missing.
    if (await this.#o.flow.isStaged(root.id)) return { status: 'connected' };
    if (stateOf(root).inForce === 0)
      throw new ConnectionError(d?.signIn === 'key' ? 'key_missing' : 'expired');
    if (a.paused || root.paused) throw new XinuError('paused', 'the owner has paused this account');
    try {
      const reason = await this.#o.health.look(a.id);
      if (reason !== null) throw new ConnectionError(reason);
      return { status: 'connected', ...(await this.#proof(a)) };
    } catch (e) {
      // What a pause has ended says nothing of the service.
      const now = this.#p.store().readTx((r) => [findRow(r, a.id), findRow(r, root.id)]);
      if (now.some((x) => x?.paused === true))
        throw new XinuError('paused', 'the owner has paused this account');
      throw e;
    }
  }
  /** Our own rule, and no less access at the service: that ends when the owner signs in again or removes it. */
  #onlyRead(id: string): void {
    const { clock } = this.#p;
    this.#p.store().tx((t) => {
      if (stateOf(rowOf(t, id)).use !== undefined)
        changeRow(t, clock, id, { connection: { use: undefined } });
    });
  }
  async #proof(a: Account): Promise<{ proof?: Proof }> {
    const rows = this.#p.store().readTx((r) => (isRoot(a) ? [a, ...partRows(r, a.id)] : [a]));
    const of = rows.find((x) => suiteOf(stateOf(x).service) === undefined && x.state === 'ok' && !x.paused);
    const d = of === undefined ? null : await descriptorOf(of);
    if (of === undefined || d === null) return {};
    const { access, calls, flow } = this.#o;
    const work = async (s: AbortSignal): Promise<Proof> => {
      const asks = beginning(d, of);
      return flow.proofOf(asks, of, await credentialsFor(s, () => access.credentials(of.id)));
    };
    return { proof: await calls.run([of.id, a.id], work) };
  }

  /** One value that the owner typed, for a guide or as a key. It waits under `entered` until it is tried. */
  async enter(id: string, entry: string | undefined, value: string): Promise<void> {
    const a = this.#p.store().readTx((r) => rowOf(r, id));
    if (a.state === 'removing') throw new XinuError('conflict', 'it is being removed');
    if (!isRoot(a)) throw new XinuError('invalid_argument', 'a part of a suite has no secret of its own');
    const d = await descriptorOf(a);
    const ofGuide = openGuide(a)?.guide.steps.flatMap((s) =>
      s.kind !== 'enter' ? [] : s.fromFile === undefined ? [s.entry] : ['client_id', 'client_secret'],
    );
    const known = ofGuide ?? (d?.signIn === 'key' ? (d.entries ?? [KEY]).map((e) => e.name) : []);
    const name = entry ?? (known.length === 1 ? known[0] : undefined);
    if (name === undefined || !known.includes(name))
      throw new XinuError('invalid_argument', 'this connection asks for no such value', { field: 'entry' });
    const { bundles } = this.#o;
    // What sets up an app of the owner is kept with the row. A key is access, and is not stored before the signature.
    const isHeld = ofGuide === undefined && d?.isUnsigned?.(a) === true;
    await (isHeld ? bundles.hold(id, name, value.trim()) : bundles.enter(id, name, value.trim()));
    this.#p.store().tx((t) => {
      const now = findRow(t, id);
      if (now !== null && isUnfinished(now)) changeRow(t, this.#p.clock, id, {});
    });
  }

  /** Values that came with the configuration of a new row. They wait like those that the owner types. */
  async keep(id: string, values: Readonly<Record<string, string>>): Promise<void> {
    const isThere = (): boolean =>
      this.#p.store().readTx((r) => {
        const a = findRow(r, id);
        return a !== null && a.state !== 'removing';
      });
    for (const [name, value] of Object.entries(values))
      if (isThere()) await this.#o.bundles.enter(id, name, value);
    // It may have been taken away meanwhile, and nothing of it stays.
    if (!isThere()) await this.#o.bundles.delete(id);
  }

  // At a start, and every hour.

  /**
   * What a crash can have left (rules 24, 26 and 49), before anything else runs. One at a time: a start that took too
   * long is tried again while the first one still waits for the helper.
   */
  repair(): Promise<void> {
    this.#repair ??= this.#putInOrder().finally(() => (this.#repair = null));
    return this.#repair;
  }
  async #putInOrder(): Promise<void> {
    this.#o.removals.resume();
    this.#tellCutOff();
    await this.#forgetLeft();
    const store = this.#p.store();
    for (const a of store.readTx(allRows)) {
      if (a.connection === null || !isRoot(a)) continue;
      try {
        await this.#o.bundles.only(a.id, () => {
          const now = store.readTx((r) => findRow(r, a.id));
          if (now === null || now.state === 'removing') return null;
          const { inForce, guide, slotsUnknown } = stateOf(now);
          // A guide goes on with what was typed for it, and so does a first try.
          return slotsUnknown === true ? null : { slot: inForce, typed: guide === undefined && inForce > 0 };
        });
      } catch (e) {
        this.#p.log().error('connections.repair', e, { account: a.id });
      }
    }
    this.#p.store().tx((t) => settleCards(t, this.#p.clock));
  }

  /** Of access that was given up and that the last process could not end any more, the owner reads how to end it. */
  #tellCutOff(): void {
    const { sharing } = this.#o.flow.attempts;
    this.#p.store().tx((t) => {
      for (const a of allRows(t)) {
        // One that is going says so when it goes.
        const { ending } = stateOf(a);
        if (ending === undefined || a.state === 'removing' || sharing.gaveUp(a.id)) continue;
        changeRow(t, this.#p.clock, a.id, { connection: { ending: undefined } });
        this.#tellForgotten(t, a);
      }
    });
  }
  #tellForgotten(t: Tx, a: Account): void {
    putNotice(t, {
      ...{ code: 'connection_forgotten', actions: ['ack'] },
      text: forgotten(nameOf(a), removeByOf(a)),
    });
  }

  /** Sign-ins without a row. What the helper does not delete now is tried again in an hour. */
  async #forgetLeft(): Promise<void> {
    const store = this.#p.store();
    for (const id of store.readTx(leftBundles)) {
      try {
        if (store.readTx((r) => findRow(r, id)) === null) await this.#o.bundles.delete(id);
        store.tx((t) => bundleForgotten(t, id, this.#p.clock.now()));
      } catch (e) {
        this.#p.log().error('connections.forget', e, { account: id });
      }
    }
  }

  /** Cards ahead of an end, and rows that nobody finished. */
  async tidy(): Promise<void> {
    const { clock } = this.#p;
    await this.#forgetLeft();
    const old = this.#p.store().tx((t) => {
      settleCards(t, clock);
      const isOld = (a: Account): boolean =>
        isUnfinished(a) &&
        clock.now() - stateOf(a).since >= UNFINISHED_MS &&
        // The parts of a try leave with it, and not before it.
        (isRoot(a) || stateOf(rootOf(t, a)).inForce > 0) &&
        // The owner is at it now, whatever the clock says.
        this.#o.flow.attempts.shown(rootOf(t, a).id) === null;
      return allRows(t).filter(isOld);
    });
    for (const a of old) {
      // One whose page was opened can have left something there, so it goes the whole way.
      if (descriptorNow(a)?.keepsApart === true) this.#p.store().tx((t) => this.#o.removals.remove(t, a.id));
      else if (isRoot(a)) await this.#o.removals.forgetNew(a.id);
      else this.#p.store().tx((t) => deleteRow(t, a));
    }
  }

  /** The ends of sign-ins, for the list of dates. */
  dates(): { name: string; at: number }[] {
    return this.#p
      .store()
      .readTx(allRows)
      .flatMap((a) => {
        if (a.connection === null || a.state !== 'ok' || !isRoot(a)) return [];
        const [first] = [...a.connection.deadlines].sort((x, y) => x.at - y.at);
        return first === undefined ? [] : [{ name: nameOf(a), at: first.at }];
      });
  }
}
const KEY = { name: 'key' };
function checkSpace(space: string): void {
  if (!SPACES.some((s) => s === space))
    throw new XinuError('invalid_argument', 'there is no such space', { field: 'space' });
}
