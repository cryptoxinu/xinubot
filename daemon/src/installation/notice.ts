import type { OwnerBody, RouteId } from '@xinu/proto';
import { metaOf, putMeta } from '../backup/claim.ts';
import type { Reader } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import type { Tx } from '../store/index.ts';
import type { HostedSeen, NoticeState } from './index.ts';

/**
 * The version of the words of R-247 that this build knows, and the oldest that still says all of it. The words themselves
 * are a resource of the app: whatever a daemon sent instead would be the operator's to change.
 */
export const NOTICE = { version: 1, min: 1 } as const;
const KEY = 'hosted_notice';
const DIGEST = /^[0-9a-f]{64}$/;

type Said = Extract<OwnerBody, { kind: 'hosted_notice' }>;
interface Signed {
  version: number;
  textDigest: string;
  daemonKeyHash: string;
  host: string;
  at: number;
}
/** What it holds for: this daemon, on this operator's computer. */
export interface Here {
  record: HostedSeen | null;
  daemonKeyHash: string;
}

/** The only routes that answer before the notice is signed (07-contracts, section 14). */
const BEFORE: ReadonlySet<string> = new Set<RouteId>([
  ...(['POST /hello', 'POST /pair/complete', 'GET /pair/status', 'POST /pair/successor'] as const),
  ...(['POST /recovery/proof', 'GET /installation', 'POST /installation/notice'] as const),
  // Cut to the states of its parts, for the asking device itself, and Stop.
  ...(['GET /health', 'POST /devices/{id}/revoke', 'POST /pause'] as const),
]);
export const beforeNotice = (route: string): boolean => BEFORE.has(route);

/** After a restore the daemon has another key, and after a move the operator another name: then it is pending again. */
export function noticeIn(r: Reader, { record, daemonKeyHash }: Here): NoticeState {
  if (record === null) return 'none';
  const text = metaOf(r, KEY);
  if (text === null) return 'pending';
  const s = JSON.parse(text) as Signed;
  const holds =
    s.version >= NOTICE.min && s.daemonKeyHash === daemonKeyHash && s.host === record.operatorName;
  return holds ? 'signed' : 'pending';
}

/** In the transaction that spends the signature. */
export function acceptNotice(t: Tx, said: Said, { record, daemonKeyHash }: Here, now: number): void {
  if (record === null) throw new XinuError('unsupported', 'this computer is your own');
  if (said.version < NOTICE.min)
    throw new XinuError('client_too_old', 'this app does not know the present words. Update it', {
      minNoticeVersion: NOTICE.min,
    });
  if (said.daemonKeyHash !== daemonKeyHash || said.host !== record.operatorName)
    throw new XinuError('approval_mismatch', 'signed for another computer');
  if (!DIGEST.test(said.textDigest))
    throw new XinuError('invalid_argument', 'the digest of the words is not one');
  const { version, textDigest, host } = said;
  putMeta(
    t,
    KEY,
    JSON.stringify({ version, textDigest, daemonKeyHash, host, at: now } satisfies Signed),
    now,
  );
}
