import type { Labels } from '@xinu/proto';
import type { SpaceContext as RunSpace } from '../bots/space-context.ts';
import { XinuError } from '../errors.ts';
import { ofMemory } from '../tools/memory/index.ts';
import type { Reader, Retriever } from '../memory/types.ts';
import type { Clock } from '../ports.ts';
import type { Store } from '../store/index.ts';
import { heldFile } from '../tools/files/attachments.ts';
import { SEEN, threadsOf } from '../tools/session-search/index.ts';
import { without } from '../voices/without.ts';
import { kindOf } from './kinds.ts';
import { better, rankOf } from './rank.ts';
import type { Asked, Asker, FileSource, SourceAnswer, SourceHit } from './types.ts';

/** The newest files of the chats that are looked through by name. */
const MOST_FILES = 20_000;
/** Pieces of documents that the search of the memory gives, of which several can be of one file. */
const MOST_PIECES = 60;
const BLOB = 'blob:';

export interface IndexParts {
  clock: Clock;
  store: () => Store;
  retriever: () => Pick<Retriever, 'search'>;
  contextOf: (runId: string) => RunSpace;
  nameOf: (bot: string) => string;
}
interface Row {
  digest: string;
  name: string;
  mediaType: string;
  size: number;
  at: number;
  thread: string;
  title: string;
  /** Null: a bot made it or brought it. */
  isOwners: boolean;
  usedAt: number | null;
}

const MINE = 'SELECT value FROM json_each($threads)';
/** Every file that a message or a card of these chats holds, by reference. The bytes stay where they are. */
const FILES = `
  SELECT x.*, t.title, b.media_type AS stored_type, b.size,
    (SELECT max(created_at) FROM file_records u WHERE u.sha256 = x.digest AND u.thread_id IN (${MINE})) AS used_at
  FROM (
    SELECT f.sha256 AS digest, a.value ->> 'name' AS name, f.media_type, m.created_at AS at, m.thread_id,
        m.role = 'owner' AS is_owners
      FROM file_refs f JOIN messages m ON m.id = f.message_id JOIN json_each(m.blocks) a
      WHERE m.thread_id IN (${MINE}) AND a.value ->> 'type' = 'attachment' AND a.value ->> 'blob' = f.sha256
        AND a.value ->> 'lost' IS NOT 1 AND ${SEEN}
    UNION ALL
    SELECT c.body ->> 'blob', c.body ->> 'name', NULL, c.created_at, c.thread_id, 0
      FROM cards c WHERE c.kind = 'file' AND c.thread_id IN (${MINE}) AND c.body ->> 'lost' IS NOT 1
  ) x JOIN threads t ON t.id = x.thread_id JOIN blobs b ON b.sha256 = x.digest
  ORDER BY x.at DESC LIMIT ${MOST_FILES}`;

/**
 * What passed through the chats of this bot, and what bots of this space have read of documents (R-173, rule 3). Both are
 * there already: nothing is written for it, and no file is opened.
 */
export function indexSource(p: IndexParts, a: Asker): FileSource {
  const { store } = p;

  /** The chats that this run may read as `session_search` does, and its own, which may be private to a device. */
  function rowsFor(r: Reader): Row[] {
    const threads = [...new Set([...threadsOf(r, p.contextOf(a.runId)).keys(), a.threadId])];
    return r
      .prepare(FILES)
      .all({ threads: JSON.stringify(threads) })
      .map((x) => ({
        ...{ digest: String(x['digest']), name: String(x['name']), title: String(x['title']) },
        ...{ mediaType: String(x['media_type'] ?? x['stored_type']), size: Number(x['size']) },
        ...{ at: Number(x['at']), thread: String(x['thread_id']), isOwners: x['is_owners'] === 1 },
        usedAt: typeof x['used_at'] === 'number' ? x['used_at'] : null,
      }));
  }
  const hitOf = (r: Row): SourceHit => ({
    ...{ ref: BLOB + r.digest, digest: r.digest, version: r.digest, name: r.name, size: r.size },
    ...{ kind: kindOf(r.mediaType), matched: [], folder: r.title, who: r.isOwners ? 'you' : p.nameOf(a.bot) },
    dates: r.isOwners ? { sent: r.at } : { made: r.at },
    ...(r.usedAt === null ? {} : { usedAt: r.usedAt }),
  });

  /** Of files that came into a chat, with when a bot read them first. */
  async function byContent(q: Asked): Promise<SourceHit[]> {
    const said = await documentsSaying(p, a, q);
    return store().readTx((r) => {
      const row = r.prepare('SELECT media_type, size FROM blobs WHERE sha256 = ?');
      return said.flatMap(({ place, name, at, labels }): SourceHit[] => {
        const digest = digestIn(place);
        const b = digest === '' ? undefined : row.get([digest]);
        if (b === undefined) return [];
        return [
          {
            ...{ ref: BLOB + digest, digest, version: digest, name, labels },
            ...{ size: Number(b['size']), kind: kindOf(String(b['media_type'])), matched: ['content'] },
            ...{ dates: { received: at }, usedAt: at },
          },
        ];
      });
    });
  }

  /** What this run may know of the bytes, by the right with which it reads them. Null: they are not there for it. */
  const knownIn = (r: Reader, digest: string): Labels | null => heldFile(r, digest, a)?.labels ?? null;

  async function search(q: Asked, limit: number): Promise<SourceAnswer> {
    const content = await byContent(q);
    return store().readTx((r) => {
      const now = p.clock.now();
      const read = new Map(content.map((h) => [h.digest, h]));
      const inChats = rowsFor(r).map((row): SourceHit => {
        const there = read.get(row.digest);
        const hit = hitOf(row);
        return there === undefined
          ? hit
          : { ...hit, matched: ['content'], usedAt: hit.usedAt ?? there.usedAt ?? 0 };
      });
      const all = [...inChats, ...content.filter((h) => !inChats.some((c) => c.digest === h.digest))];
      const fitting = all
        .map((h) => rankOf({ ...h, source }, q, { now, picks: [] }))
        // Its age alone makes nothing fit, nor does its kind.
        .filter((x) => x.why.some((w) => w === 'name' || w === 'content' || w === 'who'))
        .sort(better);
      // The same bytes under the same name in several chats are one line; under another name they are another one.
      const seen = new Set<string>();
      const hits = fitting.flatMap(({ hit, why }): SourceHit[] => {
        const h = without(hit, 'source');
        const key = `${h.digest ?? ''} ${h.name}`;
        if (seen.has(key) || seen.size > limit) return [];
        const labels = knownIn(r, h.digest ?? '');
        if (labels === null) return [];
        seen.add(key);
        const matched = why.filter((w) => w === 'name' || w === 'content');
        return [{ ...h, matched, labels }];
      });
      return { hits: hits.slice(0, limit), truncated: hits.length > limit, coverage: 'content' };
    });
  }

  const source: FileSource = {
    ...{ id: 'index', label: 'Your chats', space: a.space },
    labels: ofMemory(a.space),
    search: (q, o) => search(q, o.limit),
    check(ref) {
      const digest = digestIn(ref);
      return Promise.resolve(
        store().readTx((r) => {
          const row = r.prepare('SELECT size FROM blobs WHERE sha256 = ?').get([digest]);
          if (row === undefined) return 'gone';
          if (knownIn(r, digest) === null) return 'not_allowed';
          return { digest, version: digest, size: Number(row['size']) };
        }),
      );
    },
    fetch(ref) {
      const digest = digestIn(ref);
      const labels = store().readTx((r) => knownIn(r, digest));
      if (labels === null)
        return Promise.reject(new XinuError('not_found', 'this file is not here any more'));
      return Promise.resolve({ blob: digest, labels });
    },
  };
  return source;
}

/** A document that a bot of this space has read, and in which what was asked for stands. */
export interface Saying {
  /** `blob:<digest>` or `folder:<id>/<path>`. */
  place: string;
  name: string;
  at: number;
  labels: Labels;
}
/** What the memory knows of documents, by the rules of its own search: this space, and what is private in its chat alone. */
export async function documentsSaying(p: IndexParts, a: Asker, q: Asked): Promise<Saying[]> {
  if (q.words.length === 0) return [];
  const found = await p.retriever().search({
    ...{ ctx: p.contextOf(a.runId), text: q.words.join(' '), limit: MOST_PIECES },
    ...{ maxTokens: MOST_PIECES * 1000, kinds: ['document'], purpose: 'tool' },
    ...(a.askedBy === null ? {} : { onBehalfOf: a.askedBy }),
  });
  // A piece is named by its source and its place in it.
  const labels = new Map(found.map((i) => [i.sourceId.split('#', 1)[0] ?? '', i.labels]));
  if (labels.size === 0) return [];
  return p.store().readTx((r) =>
    r
      .prepare(
        `SELECT id, place, name, created_at FROM doc_files
         WHERE space = $space AND ifnull(thread_id, $thread) = $thread
           AND id IN (SELECT value FROM json_each($ids))`,
      )
      .all({ space: a.space, thread: a.threadId, ids: JSON.stringify([...labels.keys()]) })
      .flatMap((d) => {
        const known = labels.get(String(d['id']));
        if (known === undefined) return [];
        return [
          {
            ...{ place: String(d['place']), name: String(d['name']), at: Number(d['created_at']) },
            labels: known,
          },
        ];
      }),
  );
}
const digestIn = (ref: string): string => (ref.startsWith(BLOB) ? ref.slice(BLOB.length) : '');
