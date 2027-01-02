import type { ConnectionView, ServiceView, SetupRow } from '@xinu/proto';
import { codesFor } from '../credentials/codes.ts';
import type { Reader } from '../engine/rows.ts';
import type { Clock } from '../ports.ts';
import type { Attempts } from './attempt.ts';
import { type Taken, bareNames } from './bare-names.ts';
import type { Bundles } from './bundle.ts';
import { openGuide } from './guides.ts';
import type { Health } from './health.ts';
import { endWithOthers } from './programs.ts';
import {
  allGuards,
  allSuites,
  descriptorNamed,
  descriptorNow,
  descriptorOf,
  guideOf,
  offered,
  partsOf,
  suiteOf,
} from './registry.ts';
import { allRows, isRoot, partRows, stateOf } from './rows.ts';
import type { Account, ConnectionDescriptor, ConnectionReason, SetupGuide, Suite } from './types.ts';
import {
  type WhyItStays,
  leftAtService,
  lineOf,
  nameOf,
  removeByOf,
  staysAtService,
  whereToEnd,
} from './words.ts';

/** So long the page says what may be left at the service. What nobody renews ends by itself in the meantime. */
const LEFT_MS = 30 * 24 * 60 * 60_000;

type Word = ConnectionView['words'];
type Next = NonNullable<ConnectionView['next']>;
const NEXT: Readonly<Record<ConnectionDescriptor['signIn'], Next>> = {
  ...{
    oauth: 'sign_in',
    key: 'key',
    code: 'code',
    mac_permission: 'mac',
    live_view: 'live_view',
    none: 'signature',
  },
};

/** The word on a row: the first that fits. */
export function wordOf(a: Account, root: Account): Word {
  if (a.state === 'removing' || root.state === 'removing') return 'removing';
  if (a.paused || root.paused) return 'paused';
  if (a.state === 'ok') return 'working';
  return stateOf(a).inForce > 0 || stateOf(root).inForce > 0 ? 'needs_you' : 'not_finished';
}

/** What is looked up before the rows are read. */
export interface Known {
  descriptors: ReadonlyMap<string, ConnectionDescriptor | null>;
  /** The connections whose access stays at the service when they are removed. */
  staying: ReadonlySet<string>;
}
export const NOTHING_KNOWN: Known = { descriptors: new Map(), staying: new Set() };

/** What both apps show, and nothing in it is a secret. */
export class Views {
  readonly #attempts: Attempts;
  readonly #health: Health;
  readonly #bots: (r: Reader) => { slug: string; spaces: string[] }[];
  readonly #device: (r: Reader, id: string) => string | undefined;
  readonly #clock: Clock;
  readonly #bundles: Pick<Bundles, 'read'>;

  constructor(o: {
    attempts: Attempts;
    health: Health;
    bots: (r: Reader) => { slug: string; spaces: string[] }[];
    /** The name of a device of the owner. */
    device: (r: Reader, id: string) => string | undefined;
    clock: Clock;
    bundles: Pick<Bundles, 'read'>;
  }) {
    [this.#clock, this.#bundles] = [o.clock, o.bundles];
    [this.#attempts, this.#health, this.#bots, this.#device] = [o.attempts, o.health, o.bots, o.device];
  }

  /** The descriptors of the rows that exist; a source may have to read them. */
  async describe(rows: readonly Account[]): Promise<Known> {
    const descriptors = new Map(
      await Promise.all(rows.map(async (a) => [a.id, await descriptorOf(a)] as const)),
    );
    // The page is shown without the key store too. The removal looks again, and tells the owner what it left.
    const staying = await endWithOthers(this.#bundles, rows).catch(() => NOTHING_KNOWN.staying);
    return { descriptors, staying };
  }

  /** One for each connection. The parts of a suite stand inside it. `deviceId`: whoever reads. */
  accounts(r: Reader, known: Known, deviceId: string): ConnectionView[] {
    return allRows(r)
      .filter((a) => a.connection !== null && isRoot(a))
      .map((a) => this.one(r, a, known, deviceId));
  }

  one(r: Reader, a: Account, known: Known, deviceId: string): ConnectionView {
    const c = stateOf(a);
    const suite = suiteOf(c.service);
    const d = known.descriptors.get(a.id) ?? descriptorNow(a) ?? descriptorNamed(c.service) ?? null;
    const parts = suite === undefined ? [] : partRows(r, a.id);
    const words = wordOf(a, a);
    const stays: WhyItStays | null = known.staying.has(a.id)
      ? 'others'
      : hasNoEnd(a, suite ?? d)
        ? 'no_way'
        : null;
    const under = this.#attempts.shown(a.id);
    const by = under?.deviceId ?? this.#attempts.finishedBy(a.id);
    const on = by === null || by === deviceId ? undefined : this.#device(r, by);
    const open = openGuide(a);
    const asked = this.#next(a, { words, d, suite, choosing: under?.phase === 'choice' });
    const catching = words === 'working' && [a, ...parts].some((x) => this.#health.isCatchingUp(x.id));
    const reason: string | undefined = catching
      ? 'catching_up'
      : words === 'working' || a.paused
        ? undefined
        : c.reason;
    const can = suite === undefined ? (d?.can ?? { reads: [], asks: [] }) : canOf(partsOf(suite.id), parts);
    const sign = words === 'removing' ? null : (d?.waits?.(r, a) ?? null);
    // With nothing to sign, all that is left to do is said by the reason.
    const next = asked === 'signature' && sign === null && open === null ? undefined : asked;
    const settings = d?.settings?.(a) ?? null;
    const address = words === 'not_finished' ? (d?.address?.(a) ?? null) : null;
    const isListed = suite !== undefined || d === null || descriptorNamed(c.service) === d;
    const had = new Set(parts.map((x) => stateOf(x).service));
    const canAdd = words === 'removing' ? [] : partsOf(c.service).filter((x) => !had.has(x.id));
    const read = codesFor(r, new Set([a.id, ...parts.map((x) => x.id)]));
    return {
      ...{ id: a.id, service: c.service, space: a.space, label: lineOf(a, d) },
      ...{ rev: a.rev, words, paused: a.paused, can },
      ...(reason === undefined ? {} : { reason }),
      ...(reason === 'moved' && c.leadsTo !== undefined ? { leadsTo: c.leadsTo } : {}),
      ...(address === null ? {} : { address }),
      ...(open === null
        ? {}
        : { step: { guide: open.guide.id, n: open.at + 1, of: open.guide.steps.length } }),
      ...(next === undefined ? {} : { next }),
      ...(sign === null ? {} : { pendingId: sign }),
      ...(sign !== null && d?.isOldNews?.(a) === true ? { checkedLongAgo: true } : {}),
      ...(isListed ? {} : { own: this.#serviceOf(d, allRows(r)) }),
      ...(settings === null ? {} : { settings }),
      ...(d?.botsKey === undefined ? {} : { botsKey: d.botsKey(a) }),
      deadlines: [...c.deadlines, ...(under === null ? [] : [{ kind: under.phase, at: under.at }])],
      ...(lastSync([a, ...parts]) === 0 ? {} : { lastSync: lastSync([a, ...parts]) }),
      bots: this.#bots(r).flatMap((b) =>
        b.spaces.includes(a.space) && d?.mayUse?.(r, a, b.slug) !== false ? [b.slug] : [],
      ),
      ...(on === undefined ? {} : { on }),
      ...(c.left === undefined || this.#clock.now() - c.left > LEFT_MS || words === 'removing'
        ? {}
        : noteOf(a)),
      ...(words === 'removing' || stays === null
        ? {}
        : { stays: staysAtService(nameOf(a), stays, removeByOf(a)) }),
      ...(d?.hasConversations === true && c.inForce > 0 && words !== 'removing'
        ? { hasConversations: true }
        : {}),
      ...(read.length === 0 || words === 'removing' ? {} : { codesFor: read }),
      ...(suite === undefined
        ? {}
        : {
            canAdd: canAdd.map((x) => x.id),
            parts: parts.map((x) => {
              const said = stateOf(x);
              const by = descriptorNamed(said.service);
              const name = by?.name ?? x.label;
              return {
                ...{ id: x.id, service: said.service, name, words: wordOf(x, a), paused: x.paused },
                ...(said.reason === undefined ? {} : { reason: said.reason }),
                ...(by?.isWrittenOnlyIfAllowed === true
                  ? { edits: said.use === 'read_write' ? 'on' : 'off' }
                  : {}),
              };
            }),
          }),
    };
  }

  #next(
    a: Account,
    o: { words: Word; d: ConnectionDescriptor | null; suite: Suite | undefined; choosing: boolean },
  ): Next | undefined {
    if (o.words === 'removing') return undefined;
    if (o.choosing) return 'choose';
    if (o.words === 'paused') return 'resume';
    const open = openGuide(a);
    if (open !== null) return open.guide.steps[open.at]?.kind === 'sign' ? 'signature' : 'guide';
    if (o.words === 'working') return undefined;
    if (stateOf(a).staged !== undefined) return 'signature';
    return o.suite === undefined ? NEXT[o.d?.signIn ?? 'oauth'] : 'sign_in';
  }

  /** Every service that this build can connect. A suite is one of them, and its parts are none. */
  services(r: Reader): ServiceView[] {
    const rows = allRows(r);
    const there = offered();
    const all = this.#all(rows, there);
    const bare = bareNames(
      there.flatMap(({ id, bareName: name }) => (name === undefined ? [] : [{ id, name }])),
      () => namesHere(all, rows),
    );
    return all.map((s) => {
      const name = bare.get(s.id);
      return name === undefined ? s : { ...s, aliases: [...s.aliases, name] };
    });
  }
  #all(rows: readonly Account[], there: readonly ConnectionDescriptor[]): ServiceView[] {
    const has = (service: string, space?: string): boolean =>
      rows.some((a) => isConnected(a) && stateOf(a).service === service && (space ?? a.space) === a.space);
    return [
      ...allSuites().map((s): ServiceView => ({
        ...{
          id: s.id,
          name: s.name,
          aliases: s.aliases ?? [],
          group: 'suite',
          route: 'built_in',
          signIn: 'oauth',
        },
        ...{
          available: true,
          ...setupOf(s.registration, rows),
          can: canOf(partsOf(s.id)),
          redirect: s.redirect,
        },
        parts: partsOf(s.id).map((d) => ({ id: d.id, name: d.name, can: d.can })),
        ...(s.signInLasts === undefined ? {} : { signInLasts: s.signInLasts.days }),
        // Whoever has an account of it has met what these two announce.
        ...(s.note === undefined || has(s.id) ? {} : { note: s.note }),
        ...(s.workNote === undefined || has(s.id, 'work') ? {} : { workNote: s.workNote }),
      })),
      ...there.map((d) => this.#serviceOf(d, rows)),
    ];
  }
  #serviceOf(d: ConnectionDescriptor, rows: readonly Account[]): ServiceView {
    // The first sign-in of the owner is the one that tries it.
    const isUntried =
      d.isUntried === true && !rows.some((a) => isConnected(a) && stateOf(a).service === d.id);
    const untried = d.signIn === 'mac_permission' ? 'Not tried by us yet.' : UNTRIED;
    const notes = [...(d.note === undefined ? [] : [d.note]), ...(isUntried ? [untried] : [])];
    return {
      ...{
        id: d.id,
        name: d.name,
        aliases: d.aliases ?? [],
        group: d.group,
        route: d.route,
        signIn: d.signIn,
      },
      ...{ available: d.isClosed !== true, ...setupOf(d.registration, rows), can: d.can },
      ...(d.redirect === undefined ? {} : { redirect: d.redirect }),
      ...(d.signInLasts === undefined ? {} : { signInLasts: d.signInLasts.days }),
      ...(d.keyPage === undefined ? {} : { keyPage: d.keyPage }),
      ...(d.entries === undefined ? {} : { entries: d.entries }),
      ...(d.drop === undefined || rows.some((a) => a.connection?.service === d.id)
        ? {}
        : { canRemove: true }),
      ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
    };
  }

  /** The row "Connect accounts" of the screen "Set up" (rule 51). */
  setupRow(r: Reader): SetupRow {
    const isAccount = (a: Account): boolean => {
      const d = descriptorNamed(stateOf(a).service);
      return d?.group !== 'models' && d?.isOpen !== true;
    };
    const works = allRows(r).some((a) => a.connection !== null && a.state === 'ok' && isAccount(a));
    if (works) return { name: 'accounts', state: 'done' };
    const reason = allGuards()
      .map((g): ConnectionReason | null => g('personal', { id: 'any', group: 'other' }))
      .find((x) => x !== null);
    return reason === undefined || reason === null
      ? { name: 'accounts', state: 'next' }
      : { name: 'accounts', state: 'later', reason };
  }
}

/** All that a service or an account here is called, also what was added by its address or named by the owner. */
const namesHere = (all: readonly ServiceView[], rows: readonly Account[]): Taken[] => [
  ...all.flatMap(({ id, name, aliases, parts = [] }) =>
    [name, ...aliases, ...parts.map((p) => p.name)].map((called) => ({ id, name: called })),
  ),
  ...rows.flatMap((a) => {
    const { service: id, named } = stateOf(a);
    return [nameOf(a), ...(named === true ? [a.label] : [])].map((name) => ({ id, name }));
  }),
];

/** What has to be done before the first sign-in, and whether another account has brought it. */
function setupOf(
  guide: string | undefined,
  rows: readonly Account[],
): Pick<ServiceView, 'setup' | 'minutes' | 'place' | 'guide'> {
  const g = guideOf(guide);
  if (g === undefined) return { setup: 'none' };
  const isDone =
    g.serves === 'several_accounts' &&
    rows.some((a) => {
      const { service } = stateOf(a);
      if (!isConnected(a)) return false;
      return (suiteOf(service)?.registration ?? descriptorNamed(service)?.registration) === g.id;
    });
  return { setup: isDone ? 'done' : 'once', minutes: g.minutes, place: g.place, guide: viewOfGuide(g) };
}

const UNTRIED = 'Not tried by us yet, so you sign twice.';
const isConnected = (a: Account): boolean => isRoot(a) && a.state !== 'removing' && stateOf(a).inForce > 0;

const lastSync = (rows: readonly Account[]): number =>
  Math.max(0, ...rows.map((a) => stateOf(a).lastSync ?? 0));
/** The words of the parts that are there; without rows, of all of them. */
function canOf(all: readonly ConnectionDescriptor[], rows?: readonly Account[]): ConnectionView['can'] {
  const has = rows?.map((a) => stateOf(a).service);
  const those = all.filter((d) => has?.includes(d.id) ?? true);
  return { reads: those.flatMap((d) => d.can.reads), asks: those.flatMap((d) => d.can.asks) };
}
/** Something was given at the service, and it takes no request to end that. */
const hasNoEnd = (a: Account, by: Pick<ConnectionDescriptor, 'revoke' | 'removeBy'> | null): boolean =>
  stateOf(a).inForce > 0 && by !== null && by.removeBy !== undefined && by.revoke === undefined;
function noteOf(a: Account): Pick<ConnectionView, 'note' | 'noteWhere'> {
  const removeBy = removeByOf(a);
  return {
    note: leftAtService(nameOf(a)),
    ...(removeBy === undefined ? {} : { noteWhere: whereToEnd(removeBy) }),
  };
}
const viewOfGuide = (g: SetupGuide): NonNullable<ServiceView['guide']> => ({
  ...{ id: g.id, name: g.name, ownedBy: g.ownedBy },
  steps: g.steps.map((s) => ({
    ...{ say: s.say, kind: s.kind },
    ...((s.kind === 'open' || s.kind === 'check') && s.url !== undefined ? { url: s.url } : {}),
    ...(s.kind === 'copy' ? { text: s.value } : {}),
    ...(s.kind === 'admin' ? { text: s.request } : {}),
    ...(s.kind === 'enter' ? { entry: s.entry, secret: s.secret } : {}),
    ...(s.kind === 'enter' && s.fromFile !== undefined ? { fromFile: s.fromFile } : {}),
    ...(s.kind === 'sign' && s.key !== undefined ? { key: s.key } : {}),
  })),
});
