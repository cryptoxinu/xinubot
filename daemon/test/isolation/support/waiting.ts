import type { Kind } from './places.ts';

/**
 * What the suite cannot try yet, because the lane that builds it has not. These are reported as skipped and never as
 * passed. `until` names what that lane puts into the repository, a path or a route that answers: once one of them is
 * there, `waiting.test.ts` fails until the case is written and its row is gone from here. Those that are proven in another
 * place than this folder stand in `elsewhere.ts`.
 */
export interface Waiting {
  test: string;
  case: string;
  lane: string;
  /** Empty for the host part, which a person runs with a second real account: no file can say that it was done. */
  until: readonly string[];
  /** The places that nothing of the suite reaches before then. */
  kinds?: readonly Kind[];
}

export const WAITING: readonly Waiting[] = [
  // The host part: a second real account, signed builds and a person. `security/isolation/host.sh` has its steps.
  {
    test: 'ST-160',
    lane: 'host',
    until: [],
    case: 'files, sockets and locks opened as a second account; here the suite reads their modes',
  },
  {
    test: 'ST-163',
    lane: 'host',
    until: [],
    case: 'volumes of their own, the relay and the start disk, filled',
  },
  {
    test: 'ST-164',
    lane: 'host',
    until: [],
    case: 'ten minutes of the heaviest load, with the times of the gate',
  },
  { test: 'ST-168', lane: 'host', until: [], case: 'records and accounts, over a restart of the host' },
  { test: 'ST-169', lane: 'host', until: [], case: 'what a device on another network reaches' },
  { test: 'ST-176', lane: 'host', until: [], case: 'four cold starts' },
  {
    test: 'ST-178',
    lane: 'host',
    until: [],
    kinds: ['crash'],
    case: 'what the system keeps for each account: arguments, caches, crash reports, the search index',
  },
];
