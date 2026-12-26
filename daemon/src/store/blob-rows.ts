import type { Labels, Origin } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';
import { type Open, fail, requireLabels, requireOrigin } from './tx.ts';

export interface BlobInfo {
  sha256: string;
  size: number;
  mediaType: string;
  origin: Origin;
  labels: Labels;
}

/**
 * Of bytes that came only as a part of a larger file. They are nobody's file: no list, no bot and no backup has them, and
 * every purge takes them, as nobody could say what they are a part of.
 */
export const PART_TYPE = 'application/x-part';

/**
 * Records a blob. The row is about the bytes: who brings known ones again changes nothing that others could notice. Its
 * labels are those of the first time and decide nothing. What counts are the labels of each row that refers to it.
 */
export function putBlobRow(o: Pick<Open, 'db' | 'clock'>, b: BlobInfo): void {
  requireOrigin(b.origin);
  requireLabels(b.labels);
  // A fresh time, so that the sweep leaves it alone until its new user has taken a reference. An upload names no media
  // type here, so one that stands here comes from this host. Known bytes stay what they are when they come as a part, and
  // a part that comes as a file is one from then on.
  const known = o.db
    .prepare(
      `UPDATE blobs SET created_at = ?1, media_type = CASE
         WHEN ?2 = '${PART_TYPE}' OR (?2 = 'application/octet-stream' AND media_type <> '${PART_TYPE}')
         THEN media_type ELSE ?2 END
       WHERE sha256 = ?3`,
    )
    .run([o.clock.now(), b.mediaType, b.sha256]);
  if (known.changes > 0) return;
  o.db
    .prepare(
      'INSERT INTO blobs (sha256, size, media_type, origin, labels, refs, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)',
    )
    .run([b.sha256, b.size, b.mediaType, b.origin, JSON.stringify(b.labels), o.clock.now()]);
}

export function addRef(db: SqlDriver, sha256: string): void {
  const done = db.prepare('UPDATE blobs SET refs = refs + 1 WHERE sha256 = ?').run([sha256]);
  if (done.changes === 0) fail('not_found', 'no such file');
}

/**
 * With its last reference a file begins its day anew, as an upload does: whoever looked it up a moment ago, or copies
 * the files beside the rows, still finds it. When it was written stays as it is, since a purge goes by that. It is let go
 * after that, also when the clock was put back in between; the sweep brings both back to its own time.
 */
export function dropRef({ db, clock }: Pick<Open, 'db' | 'clock'>, sha256: string): void {
  const done = db
    .prepare(
      'UPDATE blobs SET let_go_at = iif(refs = 1, max(?1, created_at), let_go_at), refs = refs - 1 WHERE sha256 = ?2 AND refs > 0',
    )
    .run([clock.now(), sha256]);
  if (done.changes === 0) fail('conflict', 'the file has no reference to drop');
}
