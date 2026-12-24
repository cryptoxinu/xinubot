import type { Kind } from './places.ts';

/**
 * What the suite cannot try yet, because the lane that builds it has not. These are reported as skipped and never as
 * passed. `until` names what that lane puts into the repository, a path or a route that answers: once one of them is
 * there, `waiting.test.ts` fails until the case is written and its row is gone from here.
 */
export interface Waiting {
  test: string;
  case: string;
  lane: 'L09b' | 'L16' | 'L17' | 'L20' | 'L34' | 'L70a' | 'L70b' | 'L70c' | 'host';
  /** Empty for the host part, which a person runs with a second real account: no file can say that it was done. */
  until: readonly string[];
  /** The places that nothing of the suite reaches before then. */
  kinds?: readonly Kind[];
}

const INSTALL = 'apps/mac/Tools/xinu-install';
const WARDEN = 'apps/mac/Tools/xinu-warden';
const HOSTED = 'daemon/src/installation';
const NOTICE = 'daemon/src/installation/notice.ts';
const RETIRE = 'daemon/src/installation/retire.ts';
const BACKUP = 'daemon/src/backup';
const PUSH = 'daemon/src/gateway/push';
const RELEASE = 'apps/mac/Packages/Installations/Sources/Release';

export const WAITING: readonly Waiting[] = [
  // Places of ST-160 that do not exist yet.
  {
    test: 'ST-160',
    lane: 'L34',
    until: [BACKUP],
    kinds: ['backup', 'relay', 'staging'],
    case: 'a set, the relay, the staging folder and a carried copy, opened with the key of each side',
  },
  {
    test: 'ST-160',
    lane: 'L09b',
    until: [PUSH],
    kinds: ['push'],
    case: 'pushes, as the app of each side decodes them',
  },
  {
    test: 'ST-160',
    lane: 'L16',
    until: ['daemon/src/web/egress'],
    kinds: ['egress'],
    case: 'what each side sends out and writes into its log of that',
  },
  {
    test: 'ST-160',
    lane: 'L20',
    until: ['daemon/src/connectors'],
    kinds: ['connector'],
    case: 'requests of the connectors',
  },
  {
    test: 'ST-160',
    lane: 'L17',
    until: ['daemon/src/browser'],
    case: 'the browser profile and what a page keeps in it',
  },
  {
    test: 'ST-160',
    lane: 'L70a',
    until: [WARDEN, HOSTED],
    kinds: ['socket'],
    case: 'the socket of the listener, and the lock for heavy jobs: its bytes and who can write it',
  },
  // Cases of L70a.
  {
    test: 'ST-161',
    lane: 'L70a',
    until: [INSTALL, HOSTED],
    case: 'a device of the one that is led to the other through the relay, an address or a socket',
  },
  { test: 'ST-163', lane: 'L70a', until: [WARDEN], case: 'a full disk of the one' },
  {
    test: 'ST-164',
    lane: 'L70a',
    until: [WARDEN],
    case: 'memory and processor: the level, the lock for heavy jobs, the working budget',
  },
  { test: 'ST-165', lane: 'L70a', until: [INSTALL], case: 'the command of the operator shows no content' },
  {
    test: 'ST-168',
    lane: 'L70a',
    until: [INSTALL, HOSTED],
    case: 'a record that is missing, doubled, changed or swapped',
  },
  {
    test: 'ST-172',
    lane: 'L70a',
    until: [HOSTED],
    case: 'what is switched off in a hosted installation, through the daemon and at the helper',
  },
  {
    test: 'ST-173',
    lane: 'L70a',
    until: [HOSTED],
    case: 'no field, column or type for an owner or a tenant',
  },
  // Cases of L70b.
  { test: 'ST-162', lane: 'L70b', until: [BACKUP, RETIRE], case: 'a restore of the one into the other' },
  {
    test: 'ST-166',
    lane: 'L70b',
    until: [RETIRE],
    case: 'nothing is left of a retired one, broken off at each step',
  },
  {
    test: 'ST-167',
    lane: 'L70b',
    until: [PUSH, NOTICE],
    case: 'a late push after a phone has moved to the other one',
  },
  {
    test: 'ST-170',
    lane: 'L70b',
    until: [NOTICE],
    case: 'every route off the list before the notice is signed',
  },
  {
    test: 'ST-174',
    lane: 'L70b',
    until: [NOTICE],
    case: 'one pairing in the client, broken off at each step',
  },
  { test: 'ST-175', lane: 'L70b', until: [BACKUP, NOTICE], case: 'recovery by the person alone' },
  {
    test: 'ST-177',
    lane: 'L70b',
    until: ['daemon/src/installation/payer.ts'],
    case: 'whose provider account it is',
  },
  { test: 'ST-179', lane: 'L70b', until: [NOTICE], case: 'joining the wrong one, or without an invitation' },
  // Of L70c.
  {
    test: 'ST-171',
    lane: 'L70c',
    until: [RELEASE],
    case: 'a build that is placed, its journal and its way back; the suite now puts the files there itself',
  },
  // The host part: a second real account, signed builds and a person.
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
