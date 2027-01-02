import type { ReleaseEntry } from '@xinu/proto';
import { helperMethods } from '@xinu/proto/validators';
import { XinuError } from '../errors.ts';
import { isVersion } from './versions.ts';

/** Why an update was refused, or did not stay. The words for the owner stand beside each. */
export const WHY = {
  not_reached: 'The place where releases lie could not be reached.',
  withdrawn: 'This build is no longer available. Your current version is still running.',
  no_release: 'What lies there is no release of Xinu Bot.',
  wrong_digest: 'The download is not the build that you signed for.',
  no_provenance:
    'Nothing proves that the download was built by the release workflow. If every new version is refused like this, an administrator has to install the next one at the Mac.',
  bad_signature: 'The download is not signed as a build of Xinu Bot, or it was changed.',
  not_newer: 'The download is not newer than what runs.',
  macos_old: 'This version needs a newer macOS than the one on the Mac.',
  not_signed: 'Xinu Host did not find your signature on this build.',
  updater_missing: 'This Mac has no part that may put a new build in place.',
  disk_low: 'There is no room for the update and the copy of your data.',
  backup_failed: 'The backup before the update did not work.',
  snapshot_failed: 'The copy of your data before the update could not be made.',
  not_placed: 'The new build could not be put in its place.',
  interrupted: 'It was interrupted before anything was replaced.',
  not_good: 'The new build did not come up.',
  power: 'The Mac went off while the new build was put in place.',
  signature_late: 'Your signature came too late to be used. Sign once more.',
  no_login_item:
    'macOS does not start Xinu Host at login, so nothing would start it after the update. Allow Xinu Host at the Mac first: System Settings, General, Login Items.',
  by_hand: 'Somebody has installed another build at the Mac, and that one stays.',
  gone: 'Somebody had taken Xinu Host away from its place at the Mac.',
  no_previous: 'The build before is not on the Mac any more.',
  no_copy:
    'The copy of your data from before the update is not whole, and the build before cannot read the data of now.',
  not_restored: 'Your data from before the update could not be put back yet.',
  falls: 'Xinu Bot falls each time it starts.',
  no_quiet: 'The night had no quiet hour for it.',
  order_gone:
    'Your signature does not count any more: Xinu Host was started anew after it, or the device that signed was removed. Sign once more.',
} as const;
export type Why = keyof typeof WHY;
export const isWhy = (text: unknown): text is Why => typeof text === 'string' && Object.hasOwn(WHY, text);

/** Of these the owner hears as of an attack: somebody offered another build than the one that was signed. */
export const FORGED: ReadonlySet<Why> = new Set<Why>([
  ...(['wrong_digest', 'no_provenance', 'bad_signature', 'not_newer', 'not_signed'] as const),
]);

/** An error that ends an update, with its reason. */
export const because = (why: Why, code: XinuError['code'] = 'tool_failed'): XinuError =>
  new XinuError(code, WHY[why], { reason: why });
export const whyOf = (e: unknown, otherwise: Why): Why => {
  const reason = e instanceof XinuError ? e.details?.['reason'] : undefined;
  if (isWhy(reason)) return reason;
  return e instanceof XinuError && e.code === 'disk_low' ? 'disk_low' : otherwise;
};

/** While a newer build has changed the database and did not come up, all but a few routes answer this. */
export const waitsForWord = (): XinuError =>
  new XinuError('conflict', 'an update did not finish. Go back to the build before first', {
    reason: 'update_waits',
  });

const FIELDS: Readonly<Record<keyof ReleaseEntry, true>> = {
  ...{ bundleId: true, version: true, build: true, commit: true, sha256: true, size: true },
  ...{ minMacos: true, schemaVersion: true, notes: true, safety: true },
};
const known = (host: unknown): unknown =>
  typeof host === 'object' && host !== null
    ? Object.fromEntries(Object.entries(host).filter(([name]) => Object.hasOwn(FIELDS, name)))
    : host;

/** No larger image is taken. Xinu Host with its runtime and models is well below it. */
const MAX_IMAGE = 4 * 1000 ** 3;

/**
 * The part of `release.json` that is about Xinu Host. What we know of it has to be exactly right. What a later version
 * added is left out: a Mac that took it for a fault would never be offered a release again.
 */
export function readRelease(text: string): ReleaseEntry {
  let host: unknown;
  try {
    host = known((JSON.parse(text) as { host?: unknown } | null)?.host);
  } catch {
    throw because('no_release');
  }
  const authority = { body: '', keyId: '', signature: '' };
  if (!helperMethods['system.update.order'].params({ authority, release: host })) throw because('no_release');
  const r = host as ReleaseEntry;
  const right =
    isVersion(r.version) &&
    /^[0-9a-f]{40}$/.test(r.commit) &&
    /^[0-9a-f]{64}$/.test(r.sha256) &&
    r.size > 0 &&
    r.size <= MAX_IMAGE;
  if (!right) throw because('no_release');
  return r;
}
