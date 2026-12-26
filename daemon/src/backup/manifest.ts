import type { JsonObject } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import { isDigest, readSetName } from './set.ts';

export const REASONS = ['nightly', 'owner', 'pre_update', 'pre_prune'] as const;
export type Reason = (typeof REASONS)[number];

export interface BackupManifest {
  v: 1;
  set: string;
  at: number;
  reason: Reason;
  installId: string;
  epoch: number;
  headSeq: number;
  schemaVersion: number;
  /** The version that made it. `0.0.0`: a build of somebody who is at work on it, or one from before this was told. */
  appVersion: string;
  homeCommit: string;
  auditHead: { n: number; hash: string };
  identityPub: string;
  /** How far the ledger went at the snapshot. */
  ledgerN: number;
  /** The purges that were over in it. By id, as a ledger that is made again gives new numbers. */
  purges: string[];
  files: { name: 'db.age' | 'home.age'; sha256: string; plainSha256: string; size: number }[];
  blobs: { plain: string; stored: string; size: number }[];
  /** Files that the database names and that were damaged on the Mac, with no good copy anywhere. */
  lost?: { plain: string; size: number }[];
}

/** `claim.age`: the one installation that may write at a destination. */
export interface Claim {
  installId: string;
  epoch: number;
  at: number;
  /** When a second copy of the same installation found the sets of the first and stopped (rule 34). */
  twin?: number;
  /** The number of the newest line of the ledger that lies there. One that ends before it is an old one (rule 23). */
  ledger?: number;
  /**
   * That copy may lack lines which only the owner's devices still know: this installation came back without a ledger, and
   * not all of them have been heard (rule 26). Whoever restores from here asks them too, whichever set it is.
   */
  lacks?: true;
}
/** `kept.age`: the owner keeps this set although these purges came after it. */
export interface Kept {
  v: 1;
  set: string;
  purges: string[];
}

export function damaged(what: string): never {
  throw new XinuError('tool_failed', `the ${what} of the backup cannot be read`, { reason: 'set_damaged' });
}
export function isNewer(): never {
  throw new XinuError('conflict', 'this set was made by a newer Xinu Bot', { reason: 'schema_newer' });
}
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1000;
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);

function parsed(text: string, what: string): JsonObject {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return damaged(what);
  }
  return isObject(v) ? v : damaged(what);
}

const isFile = (v: unknown, name: string): boolean =>
  isObject(v) &&
  v['name'] === name &&
  isDigest(v['sha256']) &&
  isDigest(v['plainSha256']) &&
  isCount(v['size']);
const isBlob = (v: unknown): boolean =>
  isObject(v) && isDigest(v['plain']) && isDigest(v['stored']) && isCount(v['size']);
const isLost = (v: unknown): boolean => isObject(v) && isDigest(v['plain']) && isCount(v['size']);

/**
 * Reads a manifest whose MAC has been checked. `set`: the folder it lies in, so that no manifest speaks for another set.
 * A version that this program does not know is named as such: the owner needs a newer one.
 */
export function readManifest(text: string, set: string): BackupManifest {
  const m = parsed(text, 'manifest');
  if (isCount(m['v']) && m['v'] > 1) isNewer();
  const head = m['auditHead'];
  const name = readSetName(set);
  const { files, blobs, purges, lost } = m;
  const right =
    m['v'] === 1 &&
    name !== null &&
    m['set'] === set &&
    m['epoch'] === name.epoch &&
    m['headSeq'] === name.headSeq &&
    [m['at'], m['schemaVersion'], m['ledgerN']].every(isCount) &&
    REASONS.some((r) => r === m['reason']) &&
    [m['installId'], m['appVersion'], m['homeCommit'], m['identityPub']].every(isText) &&
    isObject(head) &&
    isCount(head['n']) &&
    isDigest(head['hash']) &&
    Array.isArray(files) &&
    files.length === 2 &&
    isFile(files[0], 'db.age') &&
    isFile(files[1], 'home.age') &&
    Array.isArray(blobs) &&
    blobs.every(isBlob) &&
    Array.isArray(purges) &&
    purges.every(isText) &&
    (lost === undefined || (Array.isArray(lost) && lost.every(isLost)));
  return right ? (m as unknown as BackupManifest) : damaged('manifest');
}

export function readClaim(text: string): Claim {
  const c = parsed(text, 'claim');
  const right =
    isText(c['installId']) &&
    isCount(c['epoch']) &&
    isCount(c['at']) &&
    (c['lacks'] === undefined || c['lacks'] === true) &&
    [c['twin'], c['ledger']].every((n) => n === undefined || isCount(n));
  return right ? (c as unknown as Claim) : damaged('claim');
}

export function readKept(text: string, set: string): Kept {
  const k = parsed(text, 'mark');
  const purges = k['purges'];
  const right = k['v'] === 1 && k['set'] === set && Array.isArray(purges) && purges.every(isText);
  return right ? (k as unknown as Kept) : damaged('mark');
}

/** `format.json`, which is plain and holds nothing secret. */
export interface Format {
  v: number;
  fingerprint: string;
}
export const FORMAT = 1;
export function readFormat(text: string): Format {
  const f = parsed(text, 'format');
  if (!isCount(f['v']) || typeof f['fingerprint'] !== 'string' || !/^[0-9a-f]{16}$/.test(f['fingerprint']))
    return damaged('format');
  if (f['v'] !== FORMAT)
    throw new XinuError('conflict', 'this backup has a format that this Xinu Bot does not know', {
      reason: 'format_newer',
    });
  return { v: f['v'], fingerprint: f['fingerprint'] };
}
