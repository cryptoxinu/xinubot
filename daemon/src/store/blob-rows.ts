import type { Labels, Origin } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';
import { type Open, fail, json, requireLabels, requireOrigin, unionLabels } from './tx.ts';

export interface BlobInfo {
  sha256: string;
  size: number;
  mediaType: string;
  origin: Origin;
  labels: Labels;
}

/** Records a blob. For one that is known only the labels change: they become the union. */
export function putBlobRow(o: Pick<Open, 'db' | 'clock'>, b: BlobInfo): void {
  requireOrigin(b.origin);
  requireLabels(b.labels);
  const old = o.db.prepare('SELECT labels FROM blobs WHERE sha256 = ?').get([b.sha256]);
  if (old !== undefined) {
    const labels = unionLabels(json(old, 'labels') as unknown as Labels, b.labels);
    // A fresh time, so that the sweep leaves it alone until its new user has taken a reference.
    o.db
      .prepare('UPDATE blobs SET labels = ?, created_at = ? WHERE sha256 = ?')
      .run([JSON.stringify(labels), o.clock.now(), b.sha256]);
    return;
  }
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

/** The labels a file was stored with. */
export function labelsOf(db: SqlDriver, sha256: string): Labels {
  const row = db.prepare('SELECT labels FROM blobs WHERE sha256 = ?').get([sha256]);
  return row === undefined ? fail('not_found', 'no such file') : (json(row, 'labels') as unknown as Labels);
}

export function dropRef(db: SqlDriver, sha256: string): void {
  const done = db.prepare('UPDATE blobs SET refs = refs - 1 WHERE sha256 = ? AND refs > 0').run([sha256]);
  if (done.changes === 0) fail('conflict', 'the file has no reference to drop');
}
