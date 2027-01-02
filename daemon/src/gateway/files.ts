import { forgetPreviews, forgetPreviewsOf, showsPicture } from '../bots/picture-refs.ts';
import type { SqlDriver, Store, Tx } from '../store/index.ts';
import { PART_TYPE } from '../store/blob-rows.ts';
import { type BlobStore, MAX_BLOB_BYTES, SWEEP_AGE_MS } from '../store/blobs.ts';
import { SEALED_TYPE, itemOfFile } from '../vault/sealed-file.ts';
import { readMeta, writeMeta } from './meta.ts';
import { Visibility } from './private.ts';

type Reader = Pick<SqlDriver, 'prepare'>;
/** Why a device has a file: its media type is that of the upload or the attachment, null when neither says one. */
export interface Held {
  mediaType: string | null;
}

export const UNKNOWN_TYPE = 'application/octet-stream';
const MEDIA_TYPE = /^[a-z0-9.+-]{1,64}\/[a-z0-9.+-]{1,64}$/;
export const mediaTypeOf = (given: string): string => {
  const type = given.toLowerCase();
  return MEDIA_TYPE.test(type) ? type : UNKNOWN_TYPE;
};

const ATTACHED = `SELECT f.thread_id AS id, f.media_type, m.rowid AS n
  FROM file_refs f JOIN messages m ON m.id = f.message_id WHERE f.sha256 = ?1`;
/** A picture in one of these lists of a block. The cells of a row are free text, so what stands there gives nothing. */
const inBlocks = (list: string, key: string): string =>
  `EXISTS (SELECT 1 FROM json_each(x.body, '$.blocks') b, json_each(b.value, '$.${list}') e
     WHERE CASE WHEN e.type = 'object' THEN json_extract(e.value, '$.${key}') END = ?1)`;
/** The other rows that show a file, each of which belongs to a thread. A lane that adds one adds it here. */
const SHOWN = [
  "SELECT c.thread_id AS id FROM cards c WHERE c.kind = 'file' AND json_extract(c.body, '$.blob') = ?1",
  `SELECT c.thread_id AS id FROM cards c WHERE c.kind IN ('redact_review', 'file_handoff', 'document')
     AND instr(c.body, ?1) > 0 AND (?1 IN (c.body ->> 'blob', c.body ->> '$.returned.blob')
       OR c.kind = 'document' AND c.body ->> 'digest' = ?1
       OR EXISTS (SELECT 1 FROM json_each(c.body, '$.pages') p WHERE ifnull(p.value ->> 'picture', p.value) = ?1))`,
  'SELECT d.thread_id AS id FROM drafts d WHERE d.text_blob = ?1',
  'SELECT r.thread_id AS id FROM steps s JOIN runs r ON r.id = s.run_id WHERE s.result_blob = ?1',
  'SELECT r.thread_id AS id FROM actions a JOIN runs r ON r.id = a.run_id WHERE a.payload_blob = ?1',
  `SELECT v.thread_id AS id FROM view_revs x JOIN views v ON v.id = x.view_id
     WHERE instr(x.body, ?1) > 0 AND (${inBlocks('pictures', 'blob')} OR ${inBlocks('rows', 'picture')})`,
  'SELECT n.thread_id AS id FROM sessions n WHERE n.prefix_blob = ?1 OR n.observation_blob = ?1',
].join(' UNION ALL ');

/** Whether this conversation shows the file, for a part of the host that puts it on another card of it. */
export const inThread = (r: Reader, sha: string, threadId: string): boolean =>
  r
    .prepare(`SELECT 1 FROM (SELECT id FROM (${ATTACHED}) UNION ALL ${SHOWN}) WHERE id = ?2 LIMIT 1`)
    .get([sha, threadId]) !== undefined;

/**
 * What gives a device a file: its own upload of the last day, or a place that shows the file in a thread it sees. That
 * the host holds the same bytes for somebody else is never told: they are answered like bytes nobody has (rule 37).
 */
export class Files {
  readonly #store: Store;
  readonly #r: Reader;
  readonly #seen: Visibility;
  readonly #deviceId: string;
  readonly #now: number;

  constructor(o: { store: Store; r: Reader; deviceId: string; now: number }) {
    this.#store = o.store;
    this.#r = o.r;
    this.#seen = new Visibility(o.r, o.deviceId);
    this.#deviceId = o.deviceId;
    this.#now = o.now;
  }

  /** What this device uploaded in the last day: a file, or bytes that are only a part of one. */
  own(sha: string): 'file' | 'part' | null {
    const u = this.#upload(sha);
    if (u === null) return null;
    return u.isPart === true ? 'part' : 'file';
  }

  /** The type this device supplied for a whole upload, independent of any other use of the bytes. */
  uploadType(sha: string): string | null {
    return this.#uploaded(sha)?.mediaType ?? null;
  }

  /** To read it. */
  held(sha: string): Held | null {
    return (
      this.#uploaded(sha) ??
      this.#shown(sha, (id) => this.#seen.thread(id), null) ??
      this.#proposed(sha) ??
      this.#sealed(sha) ??
      (showsPicture(this.#r, this.#deviceId, sha, this.#now, (id) => this.#seen.shows('proposalId', id))
        ? { mediaType: 'image/jpeg' }
        : null) ??
      (this.#now - toldPicture(this.#r, this.#deviceId, sha) < SWEEP_AGE_MS
        ? { mediaType: 'image/png' }
        : null)
    );
  }

  /** To name it in a thread: another thread that shows it does not count, as its labels stay there. */
  mayName(sha: string, threadId: string): boolean {
    return (this.#uploaded(sha) ?? this.#shown(sha, (id) => id === threadId, threadId)) !== null;
  }

  /** The whole text of a change that waits for the owner, or did. It may stand in no thread. */
  #proposed(sha: string): Held | null {
    const all = this.#r.prepare('SELECT id FROM proposals WHERE diff_blob = ?').all([sha]);
    return all.some((p) => this.#seen.shows('proposalId', String(p['id'])))
      ? { mediaType: 'text/plain' }
      : null;
  }

  /** The sealed file of an item that this device sees. What opens it stands in the item. */
  #sealed(sha: string): Held | null {
    const item = itemOfFile(this.#r, sha);
    return item !== null && this.#seen.vault(item) ? { mediaType: SEALED_TYPE } : null;
  }

  #upload(sha: string): Upload | null {
    const u = readMeta<Upload | null>(this.#r, uploadKey(this.#deviceId, sha), null);
    return u !== null && this.#now - u.at < SWEEP_AGE_MS ? u : null;
  }

  /** A part is no file, so it can be joined and neither read nor named. */
  #uploaded(sha: string): Held | null {
    const u = this.#upload(sha);
    return u === null || u.isPart === true ? null : { mediaType: u.mediaType };
  }

  #shown(sha: string, counts: (threadId: string) => boolean, only: string | null): Held | null {
    const unsent = this.#store.unsentWith(sha).find((u) => counts(u.threadId));
    if (unsent !== undefined) return { mediaType: mediaTypeOf(unsent.mediaType) };
    // Asked for what this device sees in the query itself, so that no list of places is ever held.
    const inThread = only === null ? '' : 'AND t.id = ?3';
    const first = (places: string, order = ''): Held | null => {
      const row = this.#r
        .prepare(
          `SELECT p.* FROM (${places}) p JOIN threads t ON t.id = p.id
           WHERE (t.private_to IS NULL OR t.private_to = ?2) ${inThread} ${order} LIMIT 1`,
        )
        .get([sha, this.#deviceId, ...(only === null ? [] : [only])]);
      if (row === undefined) return null;
      const type = row['media_type'];
      return { mediaType: typeof type === 'string' ? mediaTypeOf(type) : null };
    };
    // The newest first, as that is what is looked at.
    return first(ATTACHED, 'ORDER BY p.n DESC') ?? first(SHOWN);
  }
}

type Upload = { mediaType: string; at: number; isPart?: boolean };
const uploadKey = (deviceId: string, sha: string): `blob_upload:${string}` =>
  `blob_upload:${deviceId}:${sha}`;

const linkPictureKey = (deviceId: string, sha: string): `link_picture:${string}` =>
  `link_picture:${deviceId}:${sha}`;
const toldPicture = (r: Reader, deviceId: string, sha: string): number =>
  readMeta(r, linkPictureKey(deviceId, sha), -Infinity);
/** A talk that is looked at again and again writes this once an hour. */
const TOLD_AGAIN_MS = 60 * 60 * 1000;

/** Only the device that was given the card may read its pictures, and only as long as a card lives. */
export function noteLinkPicture(t: Tx, deviceId: string, sha: string, now: number): void {
  if (now - toldPicture(t, deviceId, sha) >= TOLD_AGAIN_MS)
    writeMeta(t, linkPictureKey(deviceId, sha), now, now);
}

/** The parts of ten files of the largest size, which is what a device sends at once. */
export const MAX_PART_BYTES = 10 * MAX_BLOB_BYTES;

/** Remembers whose upload it was, for as long as an unused file is kept. A file stays one when it comes as a part too. */
export function noteUpload(t: Tx, u: { deviceId: string; sha256: string } & Upload): void {
  forgetUploads(t, u.at);
  const key = uploadKey(u.deviceId, u.sha256);
  const before = u.isPart === true ? readMeta<Upload | null>(t, key, null) : null;
  const isFile = before !== null && before.isPart !== true;
  const isPart = u.isPart === true && !isFile;
  const mediaType = isFile ? before.mediaType : u.mediaType;
  writeMeta(t, key, { mediaType, at: u.at, ...(isPart ? { isPart } : {}) }, u.at);
}

/** Parts that this device no longer needs. Gives those that nobody else has brought or has as a file. */
export function letGoOf(t: Tx, deviceId: string, parts: readonly string[]): string[] {
  return [...new Set(parts)].filter((sha) => {
    const own = t
      .prepare("DELETE FROM meta WHERE key = ? AND json_extract(value, '$.isPart') = 1")
      .run([uploadKey(deviceId, sha)]);
    if (own.changes === 0) return false;
    const others = t.prepare("SELECT 1 FROM meta WHERE key GLOB 'blob_upload:*:' || ? LIMIT 1").get([sha]);
    const alone = t
      .prepare('SELECT 1 FROM blobs WHERE sha256 = ? AND refs = 0 AND media_type = ?')
      .get([sha, PART_TYPE]);
    return others === undefined && alone !== undefined;
  });
}

/** The oldest parts of a device that has more of them here than it may, as of files that it never joined. */
export function partsTooMany(t: Tx, deviceId: string, most = MAX_PART_BYTES): string[] {
  const start = uploadKey(deviceId, '');
  const rows = t
    .prepare(
      `SELECT sha256 FROM (
         SELECT b.sha256, sum(b.size) OVER (ORDER BY m.value ->> 'at' DESC, m.rowid DESC) AS n
         FROM meta m JOIN blobs b ON b.sha256 = substr(m.key, ?1)
         WHERE m.key GLOB ?2 AND json_extract(m.value, '$.isPart') = 1) WHERE n > ?3`,
    )
    .all([start.length + 1, `${start}*`, most]);
  return letGoOf(
    t,
    deviceId,
    rows.map((r) => String(r['sha256'])),
  );
}

export function eraseAll(blobs: Pick<BlobStore, 'erase'>, t: Tx, names: readonly string[]): void {
  const all = new Set(names);
  if (all.size > 0) blobs.erase(t, (sha) => all.has(sha));
}

/** Of a device that was never the owner's: nothing that it sent up can be named any more. */
export function forgetUploadsOf(t: Tx, deviceId: string): void {
  const drop = t.prepare('DELETE FROM meta WHERE key GLOB ?');
  for (const key of [uploadKey(deviceId, '*'), linkPictureKey(deviceId, '*')]) drop.run([key]);
  forgetPreviewsOf(t, deviceId);
}

export function forgetUploads(t: Tx, now: number): void {
  forgetPreviews(t, now);
  t.prepare("DELETE FROM meta WHERE key GLOB 'link_picture:*' AND CAST(value AS INTEGER) <= ?").run([
    now - SWEEP_AGE_MS,
  ]);
  t.prepare("DELETE FROM meta WHERE key GLOB 'blob_upload:*' AND json_extract(value, '$.at') <= ?").run([
    now - SWEEP_AGE_MS,
  ]);
}
