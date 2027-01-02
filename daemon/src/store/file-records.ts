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

/** `t` is a conversation that every device sees, or one of the device that alone sees `thread`. Both are SQL. */
const seenFrom = (thread: string): string =>
  `(t.private_to IS NULL OR t.private_to = (SELECT p.private_to FROM threads p WHERE p.id = ${thread}))`;
const SEEN = `t.space = (SELECT space FROM threads WHERE id = ?2) AND ${seenFrom('?2')}`;
/** A device that is not the owner's, or not known to be, sends no file of the owner. */
const RECORDS = `
  SELECT iif(d.is_owners = 0, 'untrusted', m.origin) AS origin, NULL AS labels, t.space, m.id AS message
    FROM file_refs f JOIN messages m ON m.id = f.message_id JOIN threads t ON t.id = f.thread_id
      LEFT JOIN devices d ON d.id = m.device_id
    WHERE f.sha256 = ?1 AND ${SEEN}
  UNION ALL
  SELECT NULL, c.labels, t.space, NULL FROM cards c JOIN threads t ON t.id = c.thread_id
    WHERE c.kind = 'file' AND json_extract(c.body, '$.blob') = ?1 AND ${SEEN}
  UNION ALL
  SELECT x.origin, x.labels, t.space, NULL FROM file_records x JOIN threads t ON t.id = x.thread_id
    WHERE x.sha256 = ?1 AND ${SEEN}`;
/** SQL: the file is here, and this space has it, or for a private `thread` what that one sees. Null: no such thread. */
export function isKnownIn(sha256: string, space: string, thread: string): string {
  const seen = `t.space = ${space} AND ${seenFrom(thread)}`;
  return `(EXISTS (SELECT 1 FROM blobs WHERE sha256 = ${sha256}) AND (
    EXISTS (SELECT 1 FROM file_refs f JOIN threads t ON t.id = f.thread_id WHERE f.sha256 = ${sha256} AND ${seen})
    OR EXISTS (SELECT 1 FROM cards c JOIN threads t ON t.id = c.thread_id
      WHERE c.kind = 'file' AND json_extract(c.body, '$.blob') = ${sha256} AND ${seen})
    OR EXISTS (SELECT 1 FROM file_records x JOIN threads t ON t.id = x.thread_id
      WHERE x.sha256 = ${sha256} AND ${seen})))`;
}

/**
 * What a conversation knows of these bytes, from the messages, the cards and the steps of its own space. Null: it does
 * not know them, whoever else has them. The row in `blobs` says who brought them first, so nobody asks that one.
 * `without`: messages that do not count, for whoever may not read them.
 */
export function knownFile(
  r: Reader,
  sha256: string,
  threadId: string,
  without: ReadonlySet<string> = new Set(),
): KnownFile | null {
  const all = r
    .prepare(RECORDS)
    .all([sha256, threadId])
    .filter((row) => !without.has(String(row['message'])))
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

/**
 * What bots had to do with a file, as far as this conversation may know. `spaces`: those that its contents come from.
 * `made`: the number of an event that is not after the last time that a bot made it or showed it on a card, or 0 when none is
 * known; null for a file that is the owner's alone. What a step made is as old as the work of its run, and what a session
 * keeps as old as the session.
 */
export function fromBots(
  r: Reader,
  sha256: string,
  threadId: string,
): { spaces: string[]; made: number | null } {
  const rows = r
    .prepare(
      `SELECT c.labels, ifnull((SELECT e.seq FROM events e WHERE e.thread_id = c.thread_id
           AND e.type = 'card.created' AND e.payload ->> '$.card.id' = c.id), 0) AS made
         FROM cards c JOIN threads t ON t.id = c.thread_id
         WHERE c.kind = 'file' AND json_extract(c.body, '$.blob') = ?1 AND ${SEEN}
       UNION ALL
       SELECT x.labels, iif(x.origin = 'agent', coalesce(
           (SELECT min(e.seq) FROM steps s JOIN events e ON e.thread_id = x.thread_id AND e.type = 'run.state'
              AND e.payload ->> '$.runId' = s.run_id AND e.payload ->> '$.state' = 'running' WHERE s.id = x.holder),
           (SELECT s.from_seq FROM sessions s WHERE s.id = x.holder), 0), NULL)
         FROM file_records x JOIN threads t ON t.id = x.thread_id WHERE x.sha256 = ?1 AND ${SEEN}`,
    )
    .all([sha256, threadId]);
  const made = rows.flatMap((x) => (x['made'] === null ? [] : [Number(x['made'])]));
  return {
    spaces: [...new Set(rows.flatMap((x) => (JSON.parse(String(x['labels'])) as Labels).spaces))],
    made: made.length === 0 ? null : Math.max(...made),
  };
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
/** A file that a step or a session keeps says something else now. What is known of it stays, and nobody knows the old one. */
export const replaceFile = (t: Tx, holder: string, from: string, to: string): void =>
  void openOf(t)
    .db.prepare('UPDATE OR REPLACE file_records SET sha256 = ? WHERE holder = ? AND sha256 = ?')
    .run([to, holder, from]);
export const forgetFiles = (t: Tx, holder: string): void =>
  void openOf(t).db.prepare('DELETE FROM file_records WHERE holder = ?').run([holder]);

/** The files that a device has sent up and may still put into a message, whoever brought the same bytes first. */
export const UPLOADED = "SELECT substr(key, -64) AS sha256 FROM meta WHERE key GLOB 'blob_upload:*'";
