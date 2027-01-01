import type { RouteId } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';

/**
 * Whether anybody has used this bot (R-725). A migration writes the mark into an empty database, and the first thing that
 * is kept takes it away for good. Xinu Host reads the same row before it lays a copy over what is here
 * (`DataFolder.isNeverUsed`).
 */
export const NEVER_USED = 'never_used';
const OPEN = 'restore_staging';

/** The copy that comes back, as the owner has signed for it. */
export interface Open {
  /** Names its folder. */
  id: string;
  set: string;
  /** Of its key. */
  fingerprint: string;
  isPlacing: boolean;
  /** When the person last did something for it. */
  touchedAt: number;
  /** Why the last try to put it in place did not work. */
  reason?: string;
}
export function openIn(r: Reader): Open | null {
  const text = metaOf(r, OPEN);
  return text === null ? null : (JSON.parse(text) as Open);
}
export const putOpen = (t: Tx, open: Open | null, now: number): void =>
  putMeta(t, OPEN, open === null ? null : JSON.stringify(open), now);

/** The message is asked for too: it is the one thing that must never be written over, whatever the mark says. */
export const isNeverUsed = (r: Reader): boolean =>
  metaOf(r, NEVER_USED) !== null &&
  r.prepare("SELECT 1 FROM messages WHERE source = 'owner' LIMIT 1").get() === undefined;

/** After a restore the database is that of a bot that was used, and no copy is on its way to it. */
export function forgetComing(t: Tx, now: number): void {
  putMeta(t, NEVER_USED, null, now);
  putOpen(t, null, now);
}

/**
 * What a device does before a copy of the person's comes back, and what keeps nothing that a restore would take from them.
 * Any other request of a device counts as use, also one of a later version that nobody has thought of here.
 */
const KEEPS_NOTHING: ReadonlySet<string> = new Set<RouteId>([
  ...(['POST /installation/notice', 'POST /installation/ready', 'POST /installation/retire'] as const),
  ...(['POST /backup/relay/carried', 'POST /backup/run', 'POST /backup/test'] as const),
  ...(['POST /restore/staging', 'PUT /restore/staging/{name}', 'POST /restore/staging/place'] as const),
  ...(['POST /restore/staging/close', 'POST /restore/seen', 'POST /sync/ledger'] as const),
  ...(['POST /pause', 'POST /resume', 'POST /cards/{id}/seen', 'POST /cards/{id}/notify'] as const),
  ...(['POST /devices/continuity', 'POST /devices/enrol', 'POST /devices/{id}/revoke'] as const),
  ...(['POST /devices/{id}/stop', 'POST /devices/{id}/drop-approval'] as const),
  ...(['POST /push/register', 'POST /push/unfollow'] as const),
  ...(['PUT /link/choice', 'PUT /link/relay', 'POST /link/more'] as const),
  ...(['POST /update/start', 'POST /update/back', 'POST /update/again', 'DELETE /update/tonight'] as const),
  ...(['POST /host/restart/prepare', 'POST /host/readiness/{id}/leave'] as const),
  ...(['POST /runtime/install/{runtime}', 'POST /shared-bots/preview'] as const),
]);
/** Of these two the name decides. The key of a provider stays on the computer through a restore. */
const byName = (route: string, name: string): boolean =>
  (route === 'POST /secrets/{name}' && /^(?:provider|backup)\./.test(name)) ||
  // The roster and unsent words are the person's. Only a read mark keeps nothing of theirs.
  (route === 'PUT /state/{key}' && name.startsWith('read:'));

const keepsNothing = (route: string, params: Readonly<Record<string, string>>): boolean =>
  route.startsWith('GET ') ||
  KEEPS_NOTHING.has(route) ||
  byName(route, params['name'] ?? params['key'] ?? '');

/**
 * Before a request of a device is carried out. The mark goes first, so that a kill in between leaves a bot that takes no
 * copy, and never one that would lose what it was just given.
 */
export function noteUse(
  store: { readTx<T>(fn: (r: Reader) => T): T; tx<T>(fn: (t: Tx) => T): T },
  route: string,
  params: Readonly<Record<string, string>>,
  now: number,
): void {
  if (keepsNothing(route, params) || store.readTx((r) => metaOf(r, NEVER_USED) === null)) return;
  store.tx((t) => {
    if (openIn(t)?.isPlacing === true) throw placing();
    putMeta(t, NEVER_USED, null, now);
  });
}
export const placing = (): XinuError =>
  new XinuError('conflict', 'the copy is being put in place now', { reason: 'placing' });
