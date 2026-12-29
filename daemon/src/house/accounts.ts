import type { Requests } from '@xinu/proto/house';
import { ConnectionError, reasonOf } from '../connections/oauth.ts';
import { registerConnectGuard, registerConnectionSource } from '../connections/registry.ts';
import { allRows, findRow, stateOf } from '../connections/rows.ts';
import type { Connections } from '../connections/service.ts';
import type {
  Account,
  ConnectionDescriptor,
  ConnectionReason,
  Credentials,
  Questions,
  ServiceAsk,
  ServiceSaid,
} from '../connections/types.ts';
import { XinuError } from '../errors.ts';
import type { Reader } from '../engine/rows.ts';
import { sha256Hex } from '@xinu/proto/signing';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import { bareJpeg } from '../pictures/bare-jpeg.ts';
import type { Store, Tx } from '../store/index.ts';
import { type Description, MOST_ANSWER } from './describe/check.ts';
import { type CodeRunner, type CodedOwn, type Hands, doneBy, isCodedOwn, thingsBy } from './describe/code.ts';
import {
  type Kept,
  calledOf,
  dropOwn,
  keptAs,
  noteLeft,
  ownNamed,
  ownOnes,
  removeByOf,
  slugs,
} from './describe/own.ts';
import { nearOf, originOf } from './describe/near.ts';
import { AT_HOME as SOMEWHERE, type Done, KEY, type Thing, doneAt, keyOf, thingsOf } from './describe/run.ts';
import { excludedSpeakers, isNotMine } from './heard.ts';
import type { AskMaker, Coded } from './makers/coded.ts';
import { CODED, MAKERS, SPOKEN, codedNamed, isSpoken, makerNamed } from './makers/index.ts';
import {
  type Allowed,
  HEARD_AS,
  type Known,
  Sonos,
  type SonosDone,
  type Sought,
} from './makers/sonos/index.ts';
import type { AskPlayer } from './makers/sonos/player.ts';
import { forgetPlace } from './near-places.ts';
import type { Home } from './nears.ts';
import { loudestOf } from './model.ts';
import { levelOf } from './ordered.ts';
import type { PartRow, Via } from './rows.ts';
import { byNight, volumeIn } from './volume.ts';
import {
  ADD_BY_TAP,
  ANOTHER_SPEAKER,
  AT_HOME,
  goesThrough,
  hasGoneSilent,
  needsSignIn,
  onHold,
} from './words.ts';

/** Accounts of makers, each a row of Connections (rule 68). A service of this kind is `house_maker.<slug>`. */
export const HOUSE_MAKER = 'house_maker';
/** The house is a matter of the owner's own life, and so are the accounts of its makers. */
export const HOME_SPACE = 'personal';
/** An account is asked for what its things are this often at most, however many screens open. */
const AGAIN_MS = 60_000;
/** One answer holds all of its things, so it may take longer than that of one lamp. */
const LIST_MS = 10_000;
/** A thing at home is looked for, has its program started, is asked, and all of that once more when it says nothing. */
const NEAR_LIST_MS = 16_000;
/** Somebody waits for the answer to a sentence while this is read. */
const SAVED_MS = 2_400;
/** A bridge gives out a key for so long after its button was pressed, and so long is it asked for one. */
const PRESS_MS = 30_000;
const PRESS_AGAIN_MS = 2_000;

export const serviceOf = (d: Description): string => `${HOUSE_MAKER}.${d.slug}`;
/** `built`: a program of a bot says what is asked (L92h). The others are tables, or code of ours. */
export const driverNamed = (slug: string, isBuilt: boolean): string =>
  `${isBuilt ? 'built' : 'described'}.${slug}`;
export const driverOf = (d: Description): string => driverNamed(d.slug, d.code !== undefined);
/** What is sent for a part and how: another text that the owner has signed is another way. */
export function wayOf(r: Reader, { driver }: Pick<PartRow, 'driver'>): string {
  const slug = /^(?:described|built)\.(.*)$/.exec(driver)?.[1];
  const own = slug === undefined ? null : keptAs(r, slug);
  return own === null ? driver : sha256Hex(own.text);
}

/** The description of a maker of ours, as the one thing at home or the one address that an account is for. */
type Reached = Description & { pin?: string };
/** What of the thing stands in the row of its account: its key in the list of what is heard, and its certificate. */
export const configOf = ({ config }: Pick<Account, 'config'>): { thing?: string; pin?: string } => ({
  ...(typeof config['thing'] === 'string' ? { thing: config['thing'] } : {}),
  ...(typeof config['pin'] === 'string' ? { pin: config['pin'] } : {}),
});
const slugOf = ({ connection }: Pick<Account, 'connection'>): string =>
  (connection?.service ?? '').slice(HOUSE_MAKER.length + 1);

export interface AccountsOptions {
  connections: () => Connections;
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  /** In one transaction: what an account has and what each of it is, as it was asked at `began`. */
  took: (t: Tx, a: Account, d: Description, things: readonly Thing[], began: number) => void;
  /** Nothing of this account is known now. */
  silent: (t: Tx, account: string) => void;
  gone: (t: Tx, account: string) => void;
  /** A connector that a bot wrote is in force no more. */
  dropped: (t: Tx, slug: string) => void;
  /** Whether it goes on is another now. */
  other: () => void;
  /** The way to one thing at home. Without it none of these is asked for anything. */
  near?: NearWay;
  /** What runs the program of a bot. Null: nothing here does. */
  code: () => CodeRunner | null;
  /** The speakers of the house that code of ours speaks to, how loud each may be, and what is known of the others. */
  speakers: (r: Reader) => Omit<Sought, 'known'> & { known: (Known & { loudest: number; part: string })[] };
}

/** Whether a request changes something. Its method does not say it: some things are switched with a GET. */
export type NearAsk = 'question' | 'act';
export interface NearCheck {
  question: NearQuestion;
  accept: (answer: ServiceSaid | null) => void | Promise<void>;
}
/** What a maker of ours asks beside what a description can: nothing of it comes from a bot, and no key goes with it. */
export interface NearQuestion extends ServiceAsk {
  /** By code of ours, whose requests follow each other: where the thing was heard a moment ago is good enough. */
  isOurs?: true;
  /**
   * Over TLS, to a thing that has made its certificate itself: it has to call itself `name` in it, and has to be the one of
   * `pin` where there is one. Before that is seen nothing of the request goes out.
   */
  cert?: { name: string; pin: string | null };
  /** Checked in the daemon immediately before dispatch, including after an address lookup is retried. */
  beforeSend?: () => void;
  /** Reads of the same speaker in the write's turn. Throw unless each still permits the write. */
  checks?: readonly NearCheck[];
  soap?: {
    /** As it stands in the header, with its quotation marks. */
    action: string;
    body: string;
    /** The longest that one answer may take. */
    ms?: number;
    /** What the owner calls the thing, for a line that names it. */
    called?: string;
  };
}
/**
 * `most`: of a volume, what it may not go above; without it the owner has named this one. `isNight`: what plays along is
 * held down by night as well. `isOrdered`: the owner ordered it, so nothing that plays along holds it back. `isRule`: a
 * rule that they have set does it, so one that plays along and is silent does not either.
 */
export type MakerAct = Requests['act']['params'] & {
  most?: number;
  isOrdered?: true;
  isRule?: true;
  isNight?: true;
  request?: object;
  requireGroup?: string | null;
  onlyAt?: number;
};
/** `words`: why it could not be done, where that is known. */
export type MakerDone = (Done | SonosDone) & { at: number; words?: string };
/** `seal`: the print of the certificate that the thing has shown, over TLS. */
export type NearSaid = ServiceSaid & { seal?: string };
export interface NearWay {
  /** The network in which the server stands now. Throws away from home. */
  home: () => Home;
  /**
   * As `Connections.ask`, for the thing with this key. The address and the port are found out by who does it. Nothing goes
   * out from `until` on, by `elapsed`, or in another network than `home`: that of the moment when somebody wanted this.
   */
  ask: (thing: string, q: NearQuestion, what: NearAsk, until: number, home: Home) => Promise<NearSaid>;
  /** It is on hold: what waits for this thing does not go out, and no program has its key any more. */
  stop: (thing: string) => Promise<void>;
  /** Nothing that ran for this thing goes on. */
  leave: (t: Tx, thing: string) => void;
}

/** A question for all things of an account: its number, and when it began. */
interface Began {
  n: number;
  at: number;
}

/** The things of the house that are reached through the account of their maker (R-467, point 5). */
export class Accounts {
  readonly #o: AccountsOptions;
  readonly #looking = new Map<string, Promise<void>>();
  readonly #looked = new Map<string, number>();
  /** How many questions for all things of an account were begun, of whatever account. */
  #questions = 0;
  /** By account: the newest question that has ended, and what it met. Null: all is well. */
  readonly #standing = new Map<string, { n: number; met: ConnectionReason | null }>();

  readonly #sonos: Sonos;

  constructor(o: AccountsOptions) {
    this.#o = o;
    this.#sonos = new Sonos(o.clock, () => o.store().readTx(excludedSpeakers));
  }

  /** In `wire`. A maker appears in Connections with the others, and has no screen of its own (R-098). */
  register(): void {
    const coded = CODED.map((m) => m.d);
    const ours = [...MAKERS, ...[...SPOKEN, ...coded].filter((d) => this.#isOpen(d))].map((d) =>
      this.#descriptor(d),
    );
    // It is added where it is heard, and not by its name.
    const listed = ours.map((x) =>
      CODED.some((m) => m.sign !== undefined && serviceOf(m.d) === x.id)
        ? { ...x, note: ADD_BY_TAP, isClosed: true as const }
        : x,
    );
    registerConnectionSource(HOUSE_MAKER, {
      list: () => [
        ...listed,
        ...this.#o
          .store()
          .readTx(ownOnes)
          .filter((d) => this.#isOpen(d))
          .map((d) => this.#ofBot(d)),
      ],
      get: (a) => {
        const d = this.#descriptionOf(a);
        if (d !== undefined && this.#isOpen(d))
          return ours.find((x) => x.id === serviceOf(d)) ?? this.#ofBot(d);
        const slug = slugOf(a);
        const row = this.#o.store().readTx((r) => keptAs(r, slug));
        const called = row ?? (d === undefined ? null : { called: d.name, removeBy: removeByOf(d) });
        return called === null ? null : this.#notInForce(slug, called);
      },
    });
    registerConnectGuard(HOUSE_MAKER, (space, { id }) =>
      id.startsWith(`${HOUSE_MAKER}.`) && space !== HOME_SPACE ? 'not_supported' : null,
    );
  }

  /** Where nothing speaks to a thing at home, a connector for one is not offered. One that is there can be taken away. */
  #isOpen = (d: Description): boolean => nearOf(d) === null || this.#o.near !== undefined;
  /** One that a bot has written: the owner signed what it does, and nobody of ours has seen it work. */
  #ofBot(d: Description): ConnectionDescriptor {
    return {
      ...this.#descriptor({ ...d, name: calledOf(d) }),
      ...{ bareName: d.name, isUntried: true },
      drop: (t) => this.#drop(t, d.slug),
    };
  }
  /** The check of this version refuses it, or it is not open here. It does nothing any more, and can be taken away like every other. */
  #notInForce(slug: string, { called, removeBy }: Pick<Kept, 'called' | 'removeBy'>): ConnectionDescriptor {
    return {
      ...{ id: `${HOUSE_MAKER}.${slug}`, name: called, group: 'other', accountKind: HOUSE_MAKER },
      ...{ route: 'built_in', signIn: 'key', can: { reads: [], asks: [] }, removeBy, isUntried: true },
      proof: () => Promise.reject(new ConnectionError('not_supported')),
      health: () => Promise.resolve('not_supported'),
      ...this.#ends(),
    };
  }
  #ends(): Required<Pick<ConnectionDescriptor, 'stop' | 'forget'>> {
    return {
      stop: async (a) => {
        this.#o.other();
        const all = this.#o.store().readTx((r) => this.#thingsAt(r, a));
        const { near } = this.#o;
        if (near !== undefined) await Promise.all(all.map((thing) => near.stop(thing)));
      },
      forget: (a) => {
        this.#looked.delete(a.id);
        this.#standing.delete(a.id);
        this.#o.store().tx((t) => {
          if (makerNamed(slugOf(a)) !== undefined)
            for (const thing of this.#thingsAt(t, a)) this.#leave(t, thing);
          this.#o.gone(t, a.id);
          const { inForce, since } = stateOf(a);
          // Nobody has worked with it yet, so what the owner signed waits for the next try.
          if (inForce === 0) return noteLeft(t, slugOf(a), this.#o.clock.now());
          // What the owner signed for this account goes with it. For another one he is asked again. A removal is tried
          // until it is done, and what was signed after it began is of another account.
          if ((keptAs(t, slugOf(a))?.at ?? 0) <= since) this.#drop(t, slugOf(a), a.id);
        });
        return Promise.resolve();
      },
    };
  }
  #descriptor(d: Description): ConnectionDescriptor {
    const coded = codedNamed(d.slug);
    const begins = (a: Account): Questions => {
      const of = coded === undefined ? d : (this.#descriptionOf(a) ?? d);
      const [began, home] = [this.#begins(), this.#homeNow(of)];
      // Why a thing at home was not asked says nothing of its key, which stays for the next try.
      const list = (c: Credentials): Promise<Thing[]> =>
        this.#list(of, c, { home }).catch((e: unknown) => {
          const isSilent = nearOf(of) !== null && e instanceof XinuError && reasonOf(e) === null;
          throw isSilent ? new ConnectionError('server_unreachable') : e;
        });
      return {
        async proof(_a, c) {
          const things = await list(c);
          const [first] = things;
          const more = things.length - 1;
          const item = first === undefined ? 'Nothing in it yet' : first.name;
          return { account: d.name, item: more > 0 ? `${item} and ${more} more` : item };
        },
        health: (_a, c) => this.#health(a, of, began, () => list(c)),
      };
    };
    return {
      ...{ id: serviceOf(d), name: d.name, group: 'other', accountKind: HOUSE_MAKER },
      ...{ route: 'built_in', can: d.can, removeBy: removeByOf(d) },
      ...(d.key === undefined
        ? { signIn: 'none' }
        : {
            signIn: 'key',
            entries: [...(coded?.entries ?? []), { name: KEY, label: d.key.label, secret: true }],
          }),
      ...(d.key?.page === undefined ? {} : { keyPage: d.key.page }),
      // A maker's interface seldom says whose account it is. What it has says enough to who looks at it.
      identity: () => Promise.resolve(null),
      begins,
      proof: (a, c) => begins(a).proof(a, c),
      health: (a, c) => begins(a).health(a, c),
      catchUp: (a) => this.look(a.id),
      ...this.#ends(),
      ...(nearOf(d) === null ? { note: goesThrough(d.name) } : { note: AT_HOME, isOftenOff: true }),
      ...(coded?.note === undefined ? {} : { note: coded.note }),
    };
  }

  /** Takes a connector of a bot away, unless an account beside `but` still works with it. */
  #drop(t: Tx, slug: string, but?: string): void {
    const service = `${HOUSE_MAKER}.${slug}`;
    const isUsed = allRows(t).some(
      (a) => a.kind === HOUSE_MAKER && a.id !== but && a.connection?.service === service,
    );
    if (isUsed || keptAs(t, slug) === null) return;
    const { origin } = keptAs(t, slug) ?? { origin: '' };
    const thing = nearOf({ origin });
    if (thing !== null) this.#leave(t, thing);
    dropOwn(t, slug);
    this.#o.connections().endOffersOf(t, service);
    this.#o.dropped(t, slug);
  }
  #leave(t: Tx, thing: string): void {
    this.#o.near?.leave(t, thing);
    // Also where no way to such things is open now: it was in the version that has asked there.
    if (this.#o.near === undefined) forgetPlace(t, thing);
  }
  /** The keys of what an account speaks to at home. */
  #thingsAt(r: Reader, a: Pick<Account, 'connection' | 'config'>): string[] {
    const slug = slugOf(a);
    if (isSpoken({ slug })) return this.#o.speakers(r).known.map((k) => `${HEARD_AS}${k.ref}`);
    const thing =
      codedNamed(slug) === undefined ? nearOf(keptAs(r, slug) ?? { origin: '' }) : configOf(a).thing;
    return thing === undefined || thing === null ? [] : [thing];
  }
  /** The connectors that were signed before `at` and that nobody has connected. */
  dropUnused(t: Tx, at: number): void {
    for (const slug of slugs(t, at)) this.#drop(t, slug);
  }

  /** How the account is. What a question met that began before the newest one that has ended says nothing of now. */
  async #health(
    a: Account,
    d: Description,
    began: Began,
    ask: () => Promise<Thing[]>,
  ): Promise<ConnectionReason | null> {
    const isInForce = stateOf(a).inForce > 0;
    const newer = (): { met: ConnectionReason | null } | undefined =>
      this.#isNewest(a.id, began) ? undefined : this.#standing.get(a.id);
    try {
      const things = await ask();
      const stands = newer();
      if (stands !== undefined) return stands.met;
      // After an hour without power this may be the first word of it, and no screen is open.
      if (isInForce) this.#took(a.id, d, things, began);
      return null;
    } catch (e) {
      const stands = newer();
      if (stands !== undefined) return stands.met;
      if (isInForce) this.#failed(a.id, d, e, began);
      const reason = this.#reasonOf(d, e);
      if (reason === null) throw e;
      return reason;
    }
  }

  async #list(
    d: Reached,
    c: Credentials,
    { signal = c.signal, home }: { signal?: AbortSignal | undefined; home: () => Home | null },
  ): Promise<Thing[]> {
    const ms = nearOf(d) === null ? LIST_MS : NEAR_LIST_MS;
    const until = this.#o.clock.elapsed() + ms;
    if (isSpoken(d)) {
      const sought = this.#o.store().readTx((r) => this.#o.speakers(r));
      const from = home();
      try {
        return await within(this.#o.clock, ms, signal, (s) =>
          this.#sonos.list(this.#wayToSpeakers(until, from, s, sought.known), sought),
        );
      } finally {
        // Whoever has left home meanwhile has heard silence, of some or of all, and that says nothing of the speakers.
        this.#needSame(d, from);
      }
    }
    const coded = codedNamed(d.slug);
    if (coded !== undefined)
      return within(this.#o.clock, ms, signal, (s) =>
        coded.list(this.#asker(d, { c, signal: s }, until, home())),
      );
    if (isCodedOwn(d))
      return within(this.#o.clock, ms, signal, (s) => thingsBy(d, this.#hands(d, c, s, until, home())));
    return within(this.#o.clock, ms, signal, (s) =>
      thingsOf(d, { ask: this.#wayTo(d, 'question', until, home()), c, signal: s }),
    );
  }

  /**
   * Taken before anything is waited for, the key too: who leaves home and comes back meanwhile is in another network by its
   * number. Null: what is asked is not at home.
   */
  #homeFor = (d: Description): Home | null => (nearOf(d) === null ? null : (this.#o.near?.home() ?? null));
  /** The same for a question that is only prepared here. Away from home it fails when it is asked. */
  #homeNow(d: Description): () => Home | null {
    try {
      const home = this.#homeFor(d);
      return () => home;
    } catch {
      return () => {
        throw new XinuError('house_not_home', 'the server was not at home when this was wanted');
      };
    }
  }
  /** What this throws is no failure of the account: nobody has been asked. */
  #needSame(d: Description, from: Home | null): void {
    if (this.#homeFor(d)?.turn !== from?.turn)
      throw new XinuError('house_away', 'the server stands in another network now');
  }
  /** Each speaker is a thing of its own, with its own address and its own program. */
  #wayToSpeakers(until: number, home: Home | null, signal: AbortSignal, known: readonly Known[]): AskPlayer {
    const { near } = this.#o;
    if (near === undefined || home === null) throw new ConnectionError('not_supported');
    return (ref, q, what) => {
      // A speaker can name another one, and the owner can mark it while a look or an act is under way.
      const key = `${HEARD_AS}${ref}`;
      if (this.#o.store().readTx((r) => isNotMine(r, key)))
        throw new XinuError('house_refused', 'the owner has excluded this speaker');
      const called = known.find((k) => k.ref === ref)?.name ?? 'Sonos speaker';
      const soap = q.soap === undefined ? {} : { soap: { ...q.soap, called } };
      return near.ask(key, { ...q, ...soap, signal }, what, until, home);
    };
  }
  #wayTo(
    d: Description,
    what: NearAsk,
    until: number,
    home: Home | null,
    more: Pick<NearQuestion, 'isOurs' | 'cert'> = {},
  ): (q: ServiceAsk) => Promise<NearSaid> {
    const thing = nearOf(d);
    if (thing === null) return (q) => this.#o.connections().ask(q);
    const { near } = this.#o;
    if (near === undefined || home === null) throw new ConnectionError('not_supported');
    return (q) => near.ask(thing, { ...q, ...more }, what, until, home);
  }
  /** What a program of a bot is run with. It gets answers, and never the key that this holds. */
  #hands(d: CodedOwn, c: Credentials, signal: AbortSignal, until: number, home: Home | null): Hands {
    const runner = this.#o.code();
    if (runner === null) throw new ConnectionError('server_unreachable');
    return { runner, ask: this.#asker(d, { c, signal }, until, home), key: keyOf(d, { c }), signal };
  }
  /** What code of ours asks its maker with. It names a path alone: the place, the key and the certificate come from here. */
  #asker(
    d: Reached,
    { c, signal }: { c: Credentials; signal: AbortSignal },
    until: number,
    home: Home | null,
  ): AskMaker {
    const key = keyOf(d, { c });
    const headers =
      d.key === undefined || key === null
        ? {}
        : { [d.key.header.toLowerCase()]: d.key.value.replace('{key}', () => key) };
    const base =
      nearOf(d) !== null ? SOMEWHERE : codedNamed(d.slug)?.byAddress === true ? placeIn(c) : d.origin;
    // A key goes to the bridge that has given it, and to no other that has learnt its name.
    if (key !== null && codedNamed(d.slug)?.isSealed === true && d.pin === undefined)
      throw new ConnectionError('expired');
    return this.#through(d, { base, headers, signal, until, home });
  }
  #through(
    d: Reached,
    o: {
      base: string;
      headers: Record<string, string>;
      signal: AbortSignal;
      until: number;
      home: Home | null;
    },
    seen: (seal: string) => void = () => undefined,
  ): AskMaker {
    const name = (nearOf(d) ?? '').replace(/^[^:]*:/, '').toLowerCase();
    return async ({ method, path, json, isPicture }, what) => {
      const url = new URL(path, o.base);
      // As it was signed for, to the letter: an address that reads another way than it is written leads elsewhere.
      if (url.origin !== o.base || (isCodedOwn(d) && url.pathname + url.search !== path))
        throw new ConnectionError('not_supported');
      const cert = codedNamed(d.slug)?.isSealed === true ? { cert: { name, pin: d.pin ?? null } } : {};
      const isOwn = isCodedOwn(d);
      const more = isOwn ? {} : { isOurs: true as const };
      const ask = this.#wayTo(d, what, o.until, o.home, { ...more, ...cert });
      const said = await ask({
        ...{ url: url.href, method, headers: o.headers, signal: o.signal },
        ...(isOwn ? { maxBytes: MOST_ANSWER } : {}),
        ...(json === undefined ? {} : { json }),
        ...(isPicture === undefined ? {} : { isPicture }),
      }).catch((e: unknown) => {
        // One that is too large says nothing of the key, which would be forgotten without a reason.
        throw e instanceof XinuError && e.code === 'unsupported' ? new ConnectionError('bad_answer') : e;
      });
      if (said.seal !== undefined) seen(said.seal);
      return said;
    };
  }
  /**
   * Waits for somebody to press the button of a thing at home, and gives the key that it then hands out with the
   * certificate that it has shown. Null: nobody has pressed it. Throws when it does not answer.
   */
  async pressed({ d, pressed }: Coded, thing: string): Promise<{ key: string; pin: string } | null> {
    const { clock } = this.#o;
    if (pressed === undefined) return null;
    const until = clock.elapsed() + PRESS_MS;
    const signal = new AbortController().signal;
    let pin: string | undefined;
    const home = this.#homeFor(d);
    for (;;) {
      const of: Reached = { ...d, origin: originOf(thing), ...(pin === undefined ? {} : { pin }) };
      const way = { base: SOMEWHERE, headers: {}, signal, until: until + NEAR_LIST_MS, home };
      const key = await pressed(this.#through(of, way, (seal) => (pin ??= seal)));
      if (key !== null) return pin === undefined ? null : { key, pin };
      if (clock.elapsed() + PRESS_AGAIN_MS >= until) return null;
      await new Promise<void>((resolve) => void clock.setTimer(PRESS_AGAIN_MS, resolve));
    }
  }

  /**
   * Asks an account once for all of its things, and sets the rows of the house by its answer. Whoever asks meanwhile gets
   * the same answer. Throws when the account does not work; who called says so to Connections. It says nothing of what a
   * question met that began before one that has ended since.
   */
  look(id: string): Promise<void> {
    const under = this.#looking.get(id);
    if (under !== undefined) return under;
    const run: Promise<void> = this.#look(id).finally(() => {
      if (this.#looking.get(id) === run) this.#looking.delete(id);
    });
    this.#looking.set(id, run);
    return run;
  }
  /** The same after something was done: a look that began before that says nothing of it. */
  async #lookAnew(id: string): Promise<void> {
    await this.#looking.get(id)?.catch(() => undefined);
    await this.look(id);
  }
  async #look(id: string): Promise<void> {
    const { clock, connections } = this.#o;
    const d = this.#needed(id);
    const began = this.#begins();
    this.#looked.set(id, clock.elapsed());
    try {
      const home = this.#homeFor(d);
      const things = await connections().use(id, HOME_SPACE, (c, signal) =>
        this.#list(d, c, { signal, home: () => home }),
      );
      // An answer that a newer one has overtaken, or of an account that was paused meanwhile, was no sync.
      if (this.#took(id, d, things, began)) connections().noteSync(id);
    } catch (e) {
      if (!this.#isNewest(id, began)) return;
      this.#failed(id, d, e, began);
      throw e;
    }
  }
  #failed(id: string, d: Description, e: unknown, began: Began): void {
    const met = this.#reasonOf(d, e) ?? (nearOf(d) === null ? null : 'server_unreachable');
    if (met === null) return;
    this.#o.store().tx((t) => this.#o.silent(t, id));
    this.#standing.set(id, { n: began.n, met });
  }
  #begins = (): Began => ({ n: ++this.#questions, at: this.#o.clock.now() });
  /** Answers may overtake each other. Only a question counts that began after the newest one that has ended. */
  #isNewest = (id: string, { n }: Began): boolean => n > (this.#standing.get(id)?.n ?? 0);
  /** Whether it counted. */
  #took(id: string, d: Description, things: readonly Thing[], began: Began): boolean {
    if (!this.#isNewest(id, began)) return false;
    const counts = this.#o.store().tx((t) => {
      const a = findRow(t, id);
      // It was paused or taken away while the maker answered. Then nobody wants to know.
      if (a === null || a.paused || a.state === 'removing') return false;
      this.#o.took(t, a, d, things, began.at);
      return true;
    });
    if (counts) this.#standing.set(id, { n: began.n, met: null });
    return counts;
  }
  #descriptionOf(a: Pick<Account, 'connection' | 'config'>): Reached | undefined {
    const slug = slugOf(a);
    const coded = codedNamed(slug);
    const { thing, pin } = configOf(a);
    if (coded?.sign !== undefined && thing !== undefined)
      return { ...coded.d, origin: originOf(thing), ...(pin === undefined ? {} : { pin }) };
    return makerNamed(slug) ?? this.#o.store().readTx((r) => ownNamed(r, slug));
  }
  #needed(id: string): Reached {
    const a = this.#o.store().readTx((r) => findRow(r, id));
    const d = a?.kind === HOUSE_MAKER ? this.#descriptionOf(a) : undefined;
    if (d === undefined) throw new XinuError('not_found', 'no such account of a maker');
    return d;
  }

  /** One at home that answers oddly is one that is starting: nobody can sign in to it, so it is asked again by itself. */
  #reasonOf(d: Description | undefined, e: unknown): ConnectionReason | null {
    const reason = reasonOf(e);
    const isNear = d !== undefined && nearOf(d) !== null;
    if (!isNear) return reason;
    const isSilent = e instanceof XinuError && reason === null && e.code === 'house_no_answer';
    return isSilent || reason === 'bad_answer' ? 'server_unreachable' : reason;
  }

  /** The server has come home, so what these said before says nothing, and nobody joins a look that began before. */
  lookAnew(ids: Iterable<string>): void {
    const all = [...ids];
    this.#looking.clear();
    for (const id of all) this.#looked.delete(id);
    this.refresh(all);
  }
  /** Rule 21: a screen opens that shows things of these accounts whose last word is old. */
  refresh(ids: Iterable<string>): void {
    for (const id of new Set(ids)) {
      const last = this.#looked.get(id);
      if (last !== undefined && this.#o.clock.elapsed() - last < AGAIN_MS) continue;
      this.#met(id, () => this.look(id)).catch(() => undefined);
    }
  }
  /** The owner asks for one thing: all of its account comes with it. */
  async read(account: string): Promise<void> {
    await this.#met(account, () => this.look(account));
  }

  /** What the owner has saved by a name in the app of a speaker's maker. Nothing for what has no such list. */
  async favourites({ account, ref }: Via): Promise<string[]> {
    const { clock, connections, store } = this.#o;
    const d = this.#needed(account);
    if (!isSpoken(d)) return [];
    const home = this.#homeFor(d);
    const until = clock.elapsed() + SAVED_MS;
    const { known } = store().readTx((r) => this.#o.speakers(r));
    return connections().use(account, HOME_SPACE, (_c, signal) =>
      within(clock, SAVED_MS, signal, (s) =>
        this.#sonos.favourites(this.#wayToSpeakers(until, home, s, known), ref),
      ),
    );
  }

  /** Throws where nothing of this account can be asked now: it stands at home, and the server does not. */
  needsReach({ account }: Via): void {
    this.#homeFor(this.#needed(account));
  }
  /** What a camera shows now. It goes to whoever asked and is kept nowhere (R-639, R-726). */
  async still({ account, ref }: Via, ms: number, signal: AbortSignal): Promise<Uint8Array> {
    const { clock, connections } = this.#o;
    const until = clock.elapsed() + ms;
    const d = this.#needed(account);
    const coded = codedNamed(d.slug);
    if (coded?.still === undefined)
      throw new XinuError('house_refused', 'this maker hands out no picture of its cameras');
    const home = this.#homeFor(d);
    try {
      const got = await connections().use(
        account,
        HOME_SPACE,
        (c, own) =>
          within(clock, until - clock.elapsed(), own, async (s) =>
            coded.still?.(this.#asker(d, { c, signal: s }, until, home), ref),
          ),
        signal,
      );
      const picture = got === undefined ? null : bareJpeg(got);
      if (picture === null) throw new XinuError('house_no_answer', 'what came is no picture');
      return picture;
    } catch (e) {
      const reason = reasonOf(e);
      if (reason === null || !(e instanceof Error)) throw e;
      // Its key says something of the account. One camera that is silent does not.
      if (reason === 'expired') return this.#met(account, () => Promise.reject(e));
      throw new XinuError('house_no_answer', 'the camera gave no picture');
    }
  }

  async act({ account, ref }: Via, m: MakerAct): Promise<MakerDone> {
    const { clock, connections } = this.#o;
    const d = this.#needed(account);
    const { ability, value, quiet = false } = m;
    // One time for all of it, from the tap on. Fetching the key is a part of it.
    const until = clock.elapsed() + m.deadlineMs;
    // Those that take no look at who asked get one number. What the owner names themselves has no limit.
    const most = m.most ?? (m.isOrdered === true ? 100 : loudestOf({}));
    const act = (): Promise<SonosDone> => {
      const home = this.#homeFor(d);
      if (isSpoken(d)) {
        const speakers = () => this.#o.store().readTx((r) => this.#o.speakers(r).known);
        const known = speakers();
        // One that plays along and is not in the house has the limit that each has at first.
        const allowed = (of: string, rooms = known): Allowed => {
          const { name, loudest, part } = rooms.find((k) => k.ref === of) ?? {
            ...{ name: ANOTHER_SPEAKER, loudest: loudestOf({}), part: null },
          };
          if (m.isOrdered === true) {
            const level = part === null ? 0 : this.#o.store().readTx((r) => levelOf(r, part));
            const own = Math.max(loudest, level);
            if (m.most !== undefined || of !== ref) return { name, most: own };
            // A number is what they want to hear. How loud one on mute stands they may not know.
            return { name, most: 100, onMute: volumeIn(value) === undefined ? own : 100 };
          }
          const own = m.isNight === true ? byNight(loudest) : loudest;
          return { name, most: of === ref && m.most !== undefined ? Math.min(m.most, own) : own };
        };
        return connections().use(account, HOME_SPACE, (_c, signal) =>
          within(clock, until - clock.elapsed(), signal, (s) =>
            this.#sonos.act(this.#wayToSpeakers(until, home, s, known), {
              ref,
              value,
              allowed,
              withinLimits: (volumes, isUnmuted) => {
                const current = speakers();
                return [...volumes].every(([room, volume]) => {
                  const { most, onMute = most } = allowed(room, current);
                  return volume <= (isUnmuted ? onMute : most);
                });
              },
              ...(m.requireGroup === undefined ? {} : { requireGroup: m.requireGroup }),
              ...(m.onlyAt === undefined ? {} : { onlyAt: m.onlyAt }),
              request: m.request,
              ...(m.isOrdered === undefined ? {} : { isOrdered: m.isOrdered }),
              ...(m.isRule === undefined ? {} : { isRule: m.isRule }),
            }),
          ),
        );
      }
      const coded = codedNamed(d.slug);
      if (coded !== undefined)
        return connections().use(account, HOME_SPACE, (c, signal) =>
          within(clock, until - clock.elapsed(), signal, (s) =>
            coded.act(this.#asker(d, { c, signal: s }, until, home), {
              ...{ ref, ability, value, quiet, most },
            }),
          ),
        );
      if (isCodedOwn(d))
        return connections().use(account, HOME_SPACE, (c, signal) =>
          within(clock, until - clock.elapsed(), signal, (s) =>
            doneBy(
              d,
              this.#hands(d, c, s, until, home),
              { ref, ability, value, quiet, most },
              this.#o.store().readTx((r) => othersOf(r, account, ref)),
            ),
          ),
        );
      return connections().use(account, HOME_SPACE, (c, signal) =>
        within(clock, until - clock.elapsed(), signal, (s) =>
          doneAt(
            d,
            { ask: this.#wayTo(d, 'act', until, home), c, signal: s },
            { ref, ability, value, quiet },
          ),
        ),
      );
    };
    const done = await this.#met(account, act, this.#begins());
    const at = clock.now();
    // It has taken it and has not said what the thing is now, or others are something else with it: all are asked once.
    const { others, ...said } = done;
    const isUnsaid = done.result === 'sent' || others === true;
    if (isUnsaid) this.#met(account, () => this.#lookAnew(account)).catch(() => undefined);
    return { ...said, at };
  }

  /**
   * What an account met goes to Connections, which alone says what becomes of it (rule 19 of L36), and to who asked in the
   * words of the house. `began`: when what `fn` asks began, where that is not looked at in there.
   */
  async #met<T>(id: string, fn: () => Promise<T>, began?: Began): Promise<T> {
    const a = this.#o.store().readTx((r) => findRow(r, id));
    const slot = a === null ? undefined : stateOf(a).inForce;
    try {
      return await fn();
    } catch (e) {
      const reason = this.#reasonOf(a === null ? undefined : this.#descriptionOf(a), e);
      if (reason === null) {
        if (!(e instanceof XinuError)) this.#o.log().error('house.account', e, { account: id });
        throw e;
      }
      const isEnded = e instanceof XinuError && e.code === 'paused';
      const isOld = began !== undefined && !this.#isNewest(id, began);
      if (!isEnded && !isOld) this.#o.connections().reportFailure(id, reason, 'house', slot);
      const isKey = reason === 'expired';
      throw new XinuError(isEnded || isKey ? 'house_refused' : 'house_no_answer', `the maker: ${reason}`);
    }
  }
}

/** The address that the owner has entered. Only what is on it over TLS gets the key. */
function placeIn(c: Credentials): string {
  const said = c.entry('address')?.trim() ?? '';
  const url = URL.parse(said.includes('://') ? said : `https://${said}`);
  if (url?.protocol !== 'https:') throw new ConnectionError('no_server');
  return url.origin;
}

/** Why nothing can be asked of a thing now, in one sentence. Null: it goes on. */
export function whyStopped({ via }: Pick<PartRow, 'via'>): string | null {
  if (via === undefined || via.state === 'ok') return null;
  if (via.state === 'silent') return hasGoneSilent(via.maker);
  return via.state === 'paused' ? onHold(via.maker) : needsSignIn(via.maker);
}

/** The accounts of makers that are there, also those without a thing. */
export const makerAccounts = (r: Reader): string[] =>
  r
    .prepare("SELECT id FROM accounts WHERE kind = ? AND state <> 'removing' ORDER BY id")
    .all([HOUSE_MAKER])
    .map((row) => String(row['id']));

/** What an account has beside this one, as its maker calls it. */
const othersOf = (r: Reader, account: string, ref: string): ReadonlySet<string> =>
  new Set(
    r
      .prepare('SELECT ref FROM house_devices WHERE account_id = ? AND ref <> ?')
      .all([account, ref])
      .map((row) => String(row['ref'])),
  );

/** Ends the work after `ms`, or with `signal`. */
async function within<T>(
  clock: Clock,
  ms: number,
  signal: AbortSignal | undefined,
  fn: (s: AbortSignal) => Promise<T>,
): Promise<T> {
  if (ms <= 0) throw new ConnectionError('server_unreachable');
  const late = new AbortController();
  const timer = clock.setTimer(ms, () => late.abort());
  try {
    return await fn(signal === undefined ? late.signal : AbortSignal.any([signal, late.signal]));
  } catch (e) {
    if (late.signal.aborted) throw new ConnectionError('server_unreachable');
    throw e;
  } finally {
    timer.cancel();
  }
}
