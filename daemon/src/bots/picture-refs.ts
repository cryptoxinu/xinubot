import { type Reader, meta } from '../engine/rows.ts';
import { XinuError } from '../errors.ts';
import { SWEEP_AGE_MS } from '../store/blobs.ts';
import type { BlobStore, Tx } from '../store/index.ts';
import { readBot } from './bot-file.ts';
import { setMeta } from './home-log.ts';
import type { HomeChange, HomeRepo } from './home-repo.ts';

const preview = (device: string, sha: string) => `bot_preview:${device}:${sha}`;
const pending = (id: string) => `bot_proposal_picture:${id}`;
const saved = (slug: string) => `bot_picture:${slug}`;
const past = (slug: string, sha: string) => `bot_past_picture:${slug}:${sha}`;
/** The same picture for the small places, and that copy as long as it is held. */
const small = (sha: string) => `bot_small:${sha}`;
const smallHeld = (sha: string) => `bot_small_held:${sha}`;
const recent = (r: Reader, key: string, now: number): boolean => {
  const at = meta(r, key);
  return at !== null && now - Number(at) < SWEEP_AGE_MS;
};
const missing = (): never => {
  throw new XinuError('not_found', 'no such picture');
};

const isThere = (r: Reader, sha: string | null): boolean =>
  sha !== null && r.prepare('SELECT 1 FROM blobs WHERE sha256 = ?').get([sha]) !== undefined;

/** Only the device that had the helper draw it may choose it. A digest in a file alone gives no access. */
export function notePreview(t: Tx, device: string, sha: string, now: number): void {
  setMeta(t, preview(device, sha), String(now), now);
}

/** Made once with the large one, by which it goes from then on. */
export function noteSmall(t: Tx, blobs: Refs, sha: string, copy: string, now: number): void {
  if (!isThere(t, smallOf(t, sha))) setMeta(t, small(sha), copy, now);
  followLarge(t, blobs, sha);
}
export const smallOf = (r: Reader, sha: string): string | null => meta(r, small(sha));

type Refs = Pick<BlobStore, 'addRef' | 'dropRef'>;
/** The small copy is held as long as anything holds the large one, and is swept with it. */
function followLarge(t: Tx, blobs: Refs, sha: string): void {
  const isHeld = t.prepare('SELECT 1 FROM blobs WHERE sha256 = ? AND refs > 0').get([sha]) !== undefined;
  const copy = isHeld ? smallOf(t, sha) : null;
  const [wanted, held] = [isThere(t, copy) ? copy : null, meta(t, smallHeld(sha))];
  if (wanted === held) return;
  if (wanted !== null) blobs.addRef(t, wanted);
  if (isThere(t, held)) blobs.dropRef(t, held ?? '');
  setMeta(t, smallHeld(sha), wanted, 0);
}
function hold(t: Tx, blobs: Refs, sha: string): void {
  blobs.addRef(t, sha);
  followLarge(t, blobs, sha);
}
function letGo(t: Tx, blobs: Refs, sha: string): void {
  blobs.dropRef(t, sha);
  followLarge(t, blobs, sha);
}

export function forgetPreviews(t: Tx, now: number): void {
  t.prepare(
    `DELETE FROM meta WHERE (key GLOB 'bot_preview:*' OR key GLOB 'bot_past_picture:*')
    AND CAST(value AS INTEGER) <= ?`,
  ).run([now - SWEEP_AGE_MS]);
}

export function forgetPreviewsOf(t: Tx, device: string): void {
  t.prepare('DELETE FROM meta WHERE key GLOB ?').run([preview(device, '*')]);
}

/** A saved picture is as public to the owner's devices as the roster. An open wish follows its proposal. */
export function showsPicture(
  r: Reader,
  device: string,
  sha: string,
  now: number,
  visible: (id: string) => boolean,
): boolean {
  const large = r
    .prepare(
      "SELECT substr(key, length('bot_small:') + 1) AS sha FROM meta WHERE key GLOB 'bot_small:*' AND value = ?",
    )
    .all([sha]);
  return [sha, ...large.map((row) => String(row['sha']))].some((one) =>
    showsLarge(r, device, one, now, visible),
  );
}
function showsLarge(
  r: Reader,
  device: string,
  sha: string,
  now: number,
  visible: (id: string) => boolean,
): boolean {
  if (recent(r, preview(device, sha), now)) return true;
  if (r.prepare("SELECT 1 FROM meta WHERE key GLOB 'bot_picture:*' AND value = ? LIMIT 1").get([sha]))
    return true;
  return r
    .prepare(
      `SELECT p.id FROM meta m JOIN proposals p ON p.id = substr(m.key, length('bot_proposal_picture:') + 1)
    WHERE m.key GLOB 'bot_proposal_picture:*' AND m.value = ? AND p.kind = 'bot' AND p.state = 'open'`,
    )
    .all([sha])
    .some((row) => visible(String(row['id'])));
}

/** The signed sheet can outlive the upload. Its reference passes to the bot in the acceptance transaction. */
export function holdPicture(t: Tx, blobs: Refs, id: string, device: string, sha: string, now: number): void {
  if (!recent(t, preview(device, sha), now)) missing();
  if (meta(t, pending(id)) === sha) return;
  hold(t, blobs, sha);
  setMeta(t, pending(id), sha, now);
}

export function releasePicture(t: Tx, blobs: Refs, id: string): void {
  const sha = meta(t, pending(id));
  if (sha === null) return;
  letGo(t, blobs, sha);
  setMeta(t, pending(id), null, 0);
}

/** A purge can lapse a proposal directly or erase shared bytes before changing the bot's file. */
export function reconcilePictures(t: Tx, blobs: BlobStore): void {
  t.prepare(
    `DELETE FROM meta WHERE (key GLOB 'bot_picture:*' OR key GLOB 'bot_proposal_picture:*')
    AND NOT EXISTS (SELECT 1 FROM blobs WHERE sha256 = meta.value)`,
  ).run();
  const gone = t
    .prepare(
      `SELECT substr(key, length('bot_proposal_picture:') + 1) AS id FROM meta
    WHERE key GLOB 'bot_proposal_picture:*' AND NOT EXISTS (
      SELECT 1 FROM proposals WHERE id = substr(meta.key, length('bot_proposal_picture:') + 1) AND state = 'open')`,
    )
    .all();
  for (const row of gone) releasePicture(t, blobs, String(row['id']));
  // Whatever took the large one takes the small one too.
  const all = t
    .prepare(
      "SELECT DISTINCT substr(key, instr(key, ':') + 1) AS sha FROM meta WHERE key GLOB 'bot_small*:*'",
    )
    .all();
  for (const row of all) {
    const sha = String(row['sha']);
    followLarge(t, blobs, sha);
    if (!isThere(t, sha) || !isThere(t, smallOf(t, sha))) setMeta(t, small(sha), null, 0);
  }
}

export const savedPicture = (r: Reader, slug: string): string | null => meta(r, saved(slug));

/** A null commit is an owner saving the same text again. Returns whether ownership changed. */
export function changePicture(
  t: Tx,
  blobs: BlobStore,
  home: HomeRepo,
  change: HomeChange,
  o: { slug: string; path: string; commit: string | null; at: number },
): boolean {
  const { slug, path, commit, at } = o;
  const before = savedPicture(t, slug);
  const text = home.view(t)?.read(path);
  let after = text == null ? null : (readBot(text).file.look?.picture ?? null);
  if (before === after) return false;
  if (after !== null) {
    const { actor, verb, proposalId } = change;
    if (verb === 'create' && proposalId !== undefined && meta(t, pending(proposalId)) === after) {
      // A different device may have signed the sheet.
      const device = t
        .prepare("SELECT source ->> 'deviceId' AS device FROM proposals WHERE id = ?")
        .get([proposalId])?.['device'];
      if (typeof device === 'string') setMeta(t, preview(device, after), null, at);
    } else if (
      verb === 'edit' &&
      proposalId === undefined &&
      actor.kind === 'owner' &&
      recent(t, preview(actor.deviceId, after), at)
    ) {
      setMeta(t, preview(actor.deviceId, after), null, at);
    } else if ((verb === 'revert' && actor.kind === 'owner') || verb === 'forget') {
      // Undo during the sweep grace period can recover a known picture. Otherwise keep only the old text.
      if (!recent(t, past(slug, after), at) || !isThere(t, after)) after = null;
    } else {
      // A file from before pictures could name a digest. Other edits may leave that text in place,
      // but saving just the same picture again needs this device's own fresh preview.
      if (commit === null) return missing();
      const old = home.sides(t, commit).before?.read(path);
      if (before === null && old != null && readBot(old).file.look?.picture === after) return false;
      missing();
    }
    if (after !== null) hold(t, blobs, after);
  }
  if (before !== null) {
    letGo(t, blobs, before);
    if (change.verb !== 'forget') setMeta(t, past(slug, before), String(at), at);
  }
  setMeta(t, saved(slug), after, at);
  return before !== after;
}
