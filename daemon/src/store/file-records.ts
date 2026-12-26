import type { Labels, Origin } from '@xinu/proto';
import type { SqlDriver } from './driver.ts';
import { type Tx, openOf } from './index.ts';
import { requireLabels, requireOrigin, unionLabels } from './tx.ts';

type Reader = Pick<SqlDriver, 'prepare'>;

/** What is known of a file: who wrote it, and what it brings into the conversation that reads it. */
export interface KnownFile {
  origin: Origin;
  labels: Labels;
}

/** Where they differ, the one that is trusted least counts. */
const LEAST_TRUSTED: readonly Origin[] = ['untrusted', 'imported', 'agent', 'system', 'owner'];

/** The conversations of its space that every device sees, and those that only its own device sees, if it is one of them. */
const SEEN = `EXISTS (SELECT 1 FROM threads mine WHERE mine.id = ?2 AND mine.space = t.space
  AND (t.private_to IS NULL OR t.private_to = mine.private_to))`;
const RECORDS = `
  SELECT m.origin, NULL AS labels, t.space FROM file_refs f JOIN messages m ON m.id = f.message_id
    JOIN threads t ON t.id = f.thread_id WHERE f.sha256 = ?1 AND ${SEEN}
  UNION ALL
  SELECT NULL, c.labels, t.space FROM cards c JOIN threads t ON t.id = c.thread_id
    WHERE c.kind = 'file' AND json_extract(c.body, '$.blob') = ?1 AND ${SEEN}
  UNION ALL
  SELECT x.origin, x.labels, t.space FROM file_records x JOIN threads t ON t.id = x.thread_id
    WHERE x.sha256 = ?1 AND ${SEEN}`;

/**
 * What a conversation knows of these bytes, from the messages, the cards and the steps of its own space. Null: it does
 * not know them, whoever else has them. The row in `blobs` says who brought them first, so nobody asks that one.
 */
export function knownFile(r: Reader, sha256: string, threadId: string): KnownFile | null {
  const all = r
    .prepare(RECORDS)
    .all([sha256, threadId])
    .flatMap((row): KnownFile[] => {
      const space = String(row['space']);
      const origin = row['origin'] as Origin | null;
      // A message says nothing of its files. The owner chose this one and did not write what is in it (R-022).
      if (row['labels'] === null)
        return [
          {
            origin: origin ?? 'untrusted',
            labels: { spaces: [space], private: false, untrusted: true, privateSources: [] },
          },
        ];
      const labels = JSON.parse(String(row['labels'])) as Labels;
      if (labels.spaces.some((s) => s !== space)) return [];
      return [{ origin: origin ?? (labels.untrusted ? 'untrusted' : 'agent'), labels }];
    });
  const origin = LEAST_TRUSTED.find((o) => all.some((k) => k.origin === o));
  return origin === undefined ? null : { origin, labels: all.map((k) => k.labels).reduce(unionLabels) };
}

/** Writes down what is known of the files that a step or a session keeps, in the place of what it kept before. */
export function noteFiles(
  t: Tx,
  o: KnownFile & { holder: string; threadId: string; files: readonly string[] },
): void {
  requireOrigin(o.origin);
  requireLabels(o.labels);
  const { db, clock } = openOf(t);
  db.prepare('DELETE FROM file_records WHERE holder = ?').run([o.holder]);
  const put = db.prepare(
    'INSERT INTO file_records (sha256, holder, thread_id, origin, labels, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const sha256 of new Set(o.files))
    put.run([sha256, o.holder, o.threadId, o.origin, JSON.stringify(o.labels), clock.now()]);
}
export const forgetFiles = (t: Tx, holder: string): void =>
  void openOf(t).db.prepare('DELETE FROM file_records WHERE holder = ?').run([holder]);

/** The files that a device has sent up and may still put into a message, whoever brought the same bytes first. */
export const UPLOADED = "SELECT substr(key, -64) AS sha256 FROM meta WHERE key GLOB 'blob_upload:*'";
