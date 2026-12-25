import type { SqlDriver, Store, Tx } from '../store/index.ts';
import { SWEEP_AGE_MS } from '../store/blobs.ts';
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

  /** Whether it is an upload of this device from the last day. */
  isOwn(sha: string): boolean {
    return this.#uploaded(sha) !== null;
  }

  /** To read it. */
  held(sha: string): Held | null {
    return (
      this.#uploaded(sha) ?? this.#shown(sha, (id) => this.#seen.thread(id), null) ?? this.#proposed(sha)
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

  #uploaded(sha: string): Held | null {
    const u = readMeta<Upload | null>(this.#r, uploadKey(this.#deviceId, sha), null);
    return u !== null && this.#now - u.at < SWEEP_AGE_MS ? { mediaType: u.mediaType } : null;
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

type Upload = { mediaType: string; at: number };
const uploadKey = (deviceId: string, sha: string): `blob_upload:${string}` =>
  `blob_upload:${deviceId}:${sha}`;

/** Remembers whose upload it was, for as long as an unused file is kept. */
export function noteUpload(t: Tx, u: { deviceId: string; sha256: string } & Upload): void {
  forgetUploads(t, u.at);
  writeMeta(t, uploadKey(u.deviceId, u.sha256), { mediaType: u.mediaType, at: u.at }, u.at);
}

/** What this device no longer needs. Gives those that nobody else has brought and nothing refers to. */
export function letGoOf(t: Tx, deviceId: string, names: readonly string[]): string[] {
  return [...new Set(names)].filter((sha) => {
    t.prepare('DELETE FROM meta WHERE key = ?').run([uploadKey(deviceId, sha)]);
    const others = t.prepare("SELECT 1 FROM meta WHERE key GLOB 'blob_upload:*:' || ? LIMIT 1").get([sha]);
    const row = t.prepare('SELECT refs FROM blobs WHERE sha256 = ?').get([sha]);
    return others === undefined && Number(row?.['refs'] ?? 1) === 0;
  });
}

export function forgetUploads(t: Tx, now: number): void {
  t.prepare("DELETE FROM meta WHERE key GLOB 'blob_upload:*' AND json_extract(value, '$.at') <= ?").run([
    now - SWEEP_AGE_MS,
  ]);
}
