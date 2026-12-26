import type { Json } from '@xinu/proto';
import type { TaskSource } from '../schema/types.ts';
import type { Proposed } from './acts.ts';

const hostOf = (address: Json | undefined): string[] => {
  const url = typeof address === 'string' ? URL.parse(address) : null;
  return url === null || !/^https?:$/.test(url.protocol) ? [] : [plain(url.hostname)];
};
/** `www.` is the same place, and so is a dot behind the name. */
const plain = (host: string): string =>
  host
    .toLowerCase()
    .replace(/^www\./, '')
    .replace(/\.$/, '');
/** Hosts that some words name: "site:kestrel.example hotels". */
const hostsIn = (words: string): string[] =>
  [...words.matchAll(/(?<![\p{L}\p{N}@.-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}(?![\p{L}\p{N}-])/gu)].flatMap((m) =>
    hostOf(`https://${m[0]}`),
  );

/** Whether code can see at all that a call goes there. */
export const hasPlace = (s: TaskSource): boolean =>
  [s.origin, s.connection, s.account].some((x) => x !== undefined);
/** Whether a call goes to this place as a service that is connected. */
export function isConnected({ account, target, tool }: Proposed, s: TaskSource): boolean {
  const accounts = [account, target['account'], target['server'], tool].filter((x) => typeof x === 'string');
  return [s.connection, s.account].some((c) => c !== undefined && accounts.includes(c));
}

export interface Place {
  host: string;
  /** A page or a site itself, a part of another page, a service that is connected, or a place that a search only names. */
  by: 'page' | 'frame' | 'connection' | 'search';
}
/**
 * The places that a call goes to. A search goes to the service that the owner chose for searching, which is no place of a
 * task: only what it asks for by name counts. A call with several addresses is judged address by address.
 */
export function placesOf(p: Proposed, sources: readonly TaskSource[]): Place[] {
  if (p.eachAddress === true) return [];
  if (p.sink?.kind === 'listed_search') return placed('search', hostsIn(p.sink.query));
  const { subject, target } = p;
  const pages = [
    ...(subject?.kind === 'site' ? [subject.origin] : []),
    ...[p.address?.url, p.typed?.origin, p.audience?.site, target['origin'], target['url'], target['site']],
  ].flatMap(hostOf);
  const connected = [
    target['resource'],
    ...sources.filter((s) => isConnected(p, s)).map((s) => s.origin),
  ].flatMap(hostOf);
  return [
    ...placed(target['frame'] === true ? 'frame' : 'page', pages),
    ...placed(
      'connection',
      connected.filter((h) => !pages.includes(h)),
    ),
  ];
}
const placed = (by: Place['by'], hosts: readonly string[]): Place[] =>
  [...new Set(hosts)].map((host) => ({ host, by }));
/** Whether a host is a place that a rule names, or lies under it: `m.kestrel.example` is Kestrel too. */
export function isAt({ host }: Pick<Place, 'host'>, origin: string): boolean {
  const [place] = hostOf(origin);
  return place !== undefined && (host === place || host.endsWith(`.${place}`));
}
