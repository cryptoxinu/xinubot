import type { Json } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { Registry } from '../registry.ts';
import type {
  Account,
  Begun,
  ConnectGuard,
  ConnectionDescriptor,
  ConnectionSource,
  SetupGuide,
  Suite,
} from './types.ts';

// What other modules hand over in `wire` (R-098). A connector registers one descriptor, and adds no screen.

const descriptors = new Registry<string, ConnectionDescriptor>('connection');
const suites = new Registry<string, Suite>('suite of connections');
const sources = new Registry<string, ConnectionSource>('source of connections');
const guides = new Registry<string, SetupGuide>('setup guide');
const guards = new Registry<string, ConnectGuard>('connect guard');

const ID = /^[a-z][a-z0-9_]{0,63}$/;
function named(what: string, id: string): string {
  if (!ID.test(id)) throw new XinuError('invalid_argument', `the ${what} has no plain id: ${id}`);
  return id;
}

export function registerConnection(d: ConnectionDescriptor): void {
  // The owner sees one entry for each id, whether it is one service or a suite of them.
  if (suites.get(d.id) !== undefined)
    throw new XinuError('conflict', `the connection ${d.id} has the id of a suite`);
  descriptors.add(named('connection', d.id), d);
}
export function registerSuite(s: Suite): void {
  if (descriptors.get(s.id) !== undefined)
    throw new XinuError('conflict', `the suite ${s.id} has the id of a connection`);
  suites.add(named('suite', s.id), s);
}
/** For rows of one kind whose descriptors are read when they are asked for, and never at registration (R-137). */
export const registerConnectionSource = (kind: string, s: ConnectionSource): void => sources.add(kind, s);
export const registerGuide = (g: SetupGuide): void => guides.add(named('guide', g.id), g);
/** Asked before a row is created, and again before a new identity is taken in. */
export const registerConnectGuard = (name: string, g: ConnectGuard): void => guards.add(name, g);

export const suiteOf = (id: string): Suite | undefined => suites.get(id);
export const allSuites = (): Suite[] => suites.keys().flatMap((k) => suites.get(k) ?? []);
export const guideOf = (id: string | undefined): SetupGuide | undefined =>
  id === undefined ? undefined : guides.get(id);
export const partsOf = (suite: string): ConnectionDescriptor[] =>
  descriptors
    .keys()
    .flatMap((k) => descriptors.get(k) ?? [])
    .filter((d) => d.suite === suite);
export const guardNames = (): string[] => guards.keys();
export const allGuards = (): ConnectGuard[] => guards.keys().flatMap((k) => guards.get(k) ?? []);

/** Everything that this build can connect, without the parts of suites. */
export const offered = (): ConnectionDescriptor[] => [
  ...descriptors
    .keys()
    .flatMap((k) => descriptors.get(k) ?? [])
    .filter((d) => d.suite === undefined),
  ...sources.keys().flatMap((k) => sources.get(k)?.list() ?? []),
];
/** By the id under which the owner chose it. */
export const descriptorNamed = (id: string): ConnectionDescriptor | undefined =>
  descriptors.get(id) ?? offered().find((d) => d.id === id);

/** What a source makes of a service that the owner describes or chose from its list. Null: nothing has to be looked at. */
export function beginWith(
  definition: Json | null,
  q: { service: string; space: string; label?: string },
): Promise<Begun> | null {
  if (definition === null && descriptors.get(q.service) !== undefined) return null;
  const kind = descriptorNamed(q.service)?.accountKind;
  const source = kind === undefined ? undefined : sources.get(kind);
  if (source?.begin === undefined && definition === null) return null;
  if (source?.begin === undefined)
    throw new XinuError('invalid_argument', 'this service is not described by hand', { field: 'definition' });
  return source.begin(definition, q);
}

/** As `descriptorOf`, for whoever reads inside a transaction. Undefined when its source has to look first. */
export function descriptorNow(a: Account): ConnectionDescriptor | null | undefined {
  const own = a.connection === null ? undefined : descriptors.get(a.connection.service);
  if (own !== undefined) return own;
  const found = sources.get(a.kind)?.get(a) ?? null;
  return found instanceof Promise ? undefined : found;
}
/** The descriptor of a row that exists. Null: the part of Xinu Bot that brought it is gone. */
export async function descriptorOf(a: Account): Promise<ConnectionDescriptor | null> {
  const own = a.connection === null ? undefined : descriptors.get(a.connection.service);
  if (own !== undefined) return own;
  return (await sources.get(a.kind)?.get(a)) ?? null;
}

/**
 * What is wrong with what is registered, one sentence each. `kinds`: the kinds of account that a connector works on.
 * `pnpm check` fails on any of them; the start stops only for the ones about suites, which no owner could repair.
 */
export function faultsOf(kinds: readonly string[] = []): { orphans: string[]; faults: string[] } {
  const orphans: string[] = [];
  const faults: string[] = [];
  const all = descriptors.keys().flatMap((k) => descriptors.get(k) ?? []);
  for (const d of all) {
    if (d.suite !== undefined && suites.get(d.suite) === undefined)
      orphans.push(`${d.id} is a part of ${d.suite}, which nobody has registered`);
  }
  for (const s of allSuites()) {
    if (partsOf(s.id).length === 0) orphans.push(`the suite ${s.id} has no part`);
    if (s.registration !== undefined && guides.get(s.registration) === undefined)
      faults.push(`the suite ${s.id} has no guide ${s.registration}`);
  }
  for (const d of [...all, ...sources.keys().flatMap((k) => sources.get(k)?.list() ?? [])]) {
    const lacks = (what: string): void => void faults.push(`${d.id} has no ${what}`);
    const given = d as Partial<ConnectionDescriptor>;
    if (typeof given.proof !== 'function') lacks('proof');
    if (typeof given.health !== 'function') lacks('health');
    if (d.can.reads.length + d.can.asks.length === 0) lacks('words for what it can do');
    if (d.signIn === 'oauth' && d.oauth === undefined) lacks('oauth');
    if (d.suite === undefined) {
      if (d.identity === undefined) lacks('identity');
      if (d.removeBy === undefined) lacks('removeBy');
      if (d.signIn === 'oauth' && d.redirect === undefined) lacks('redirect');
      if (d.registration !== undefined && guides.get(d.registration) === undefined)
        faults.push(`${d.id} has no guide ${d.registration}`);
    } else if (d.granted === undefined) lacks('granted');
  }
  const known = new Set([...all.map((d) => d.accountKind), ...sources.keys()]);
  for (const kind of kinds)
    if (kind !== 'suite' && !known.has(kind)) faults.push(`accounts of the kind ${kind} have no descriptor`);
  return { orphans, faults };
}

/** At the end of `wire`: a part without its suite stops the start and is named. */
export function refuseOrphans(): void {
  const [first] = faultsOf().orphans;
  if (first !== undefined) throw new XinuError('conflict', first);
}

/**
 * How `Labels.privateSources` names an account, or one conversation or file in it. Whatever a connector hands to a bot
 * carries it, so that "Also forget what it read" finds the text and everything that was made with it.
 */
export const sourceRef = (accountId: string, inside?: string): string =>
  inside === undefined ? accountId : `${accountId}/${inside}`;
