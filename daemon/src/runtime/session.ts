import { randomUUID } from 'node:crypto';
import type { Labels, ThreadRecord } from '@xinu/proto';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import type { CanonicalMessage } from '../models/types.ts';
import type { Clock } from '../ports.ts';
import { type PrefixTexts, assemble } from '../prompt/assemble.ts';
import type { Prefix, PromptSources } from '../prompt/types.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { jsonBlob, readJson } from '../tools/stored.ts';

export type SessionReason = 'new' | 'idle' | 'reset' | 'compaction' | 'purge';

/** A place in a thread: a run, and one of its steps. Many things can have one time, so no time says it. */
export interface Mark {
  run: string;
  step: string;
}

/** `sessions.observation_blob`: what stands between the prefix and the first step of the session. */
export type Opening = {
  v: 1;
  /** The lines of the log or digest alone. The next compaction adds to them. */
  notes: string;
  /** Up to where the notes tell what was said. */
  until: Mark;
} & (
  | /** `messages`: what the compaction left as it was, after the log. */
    { log: string; throughStepId: string; messages: CanonicalMessage[] }
  | { digest: string; exchanges: CanonicalMessage[]; throughTseq: number }
);

export interface Session {
  id: string;
  threadId: string;
  no: number;
  reason: SessionReason;
  prefix: Prefix;
  startedAt: number;
  opening: Opening | null;
}

type Reader = Pick<Tx, 'prepare'>;

export interface SessionParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  sources: () => PromptSources;
  harness: string;
}

/** The rows of `sessions`, and the prefix that each keeps byte for byte (rule 1). */
export class Sessions {
  readonly #p: SessionParts;

  constructor(p: SessionParts) {
    this.#p = p;
  }

  /** The session in force. Null before the first one. A blob of it that a purge has taken throws `not_found`. */
  async current(threadId: string): Promise<Session | null> {
    const row = this.#p.store().readTx((r) => rowOf(r, threadId));
    if (row === undefined) return null;
    const blobs = this.#p.blobs();
    const observation = row['observation_blob'];
    return {
      ...{ id: String(row['id']), threadId, no: Number(row['session_no']) },
      ...{ reason: row['reason'] as SessionReason, startedAt: Number(row['started_at']) },
      prefix: await readJson<Prefix>(blobs, String(row['prefix_blob'])),
      opening: typeof observation === 'string' ? await readJson<Opening>(blobs, observation) : null,
    };
  }

  /** Builds the prefix of a new session from the files as they are now. */
  async build(bot: string, space: string): Promise<Prefix> {
    const { sources, harness, log } = this.#p;
    const s = sources();
    const [owner, identity, memory, indexes] = await Promise.all([
      s.owner(),
      s.bot(bot),
      s.memory(bot, space),
      s.indexes(bot, space),
    ]);
    const texts: PrefixTexts = {
      ...{ harness, profile: owner.profile, standing: owner.standing },
      ...{ soul: identity.soul, voiceCard: identity.voiceCard },
      ...{ memory: memory.memory, spaceIndex: memory.spaceIndex },
      ...{ skills: indexes.skills, connectors: indexes.connectors },
    };
    const { prefix, over } = assemble({ tools: s.tools(bot), texts });
    if (over.length > 0) log().info('prompt.over', { bot, parts: over.join(), ...prefix.tokens });
    return prefix;
  }

  /** Writes the row of a new session and makes it the one in force, in the caller's transaction (rule 32). */
  open(
    t: Tx,
    o: { threadId: string; reason: SessionReason; prefix: Prefix; labels: Labels; opening?: Opening },
  ): Session {
    const { blobs, clock } = this.#p;
    const before = rowOf(t, o.threadId);
    const no = before === undefined ? threadNo(t, o.threadId) : Number(before['session_no']) + 1;
    const at = clock.now();
    const id = `ses_${randomUUID()}`;
    const about = { origin: 'agent', labels: o.labels } as const;
    const prefix = jsonBlob(blobs(), o.prefix, about);
    prefix.put(t);
    const opening = o.opening === undefined ? null : jsonBlob(blobs(), o.opening, about);
    opening?.put(t);
    t.prepare(
      `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, compacted_from,
         observation_blob, labels, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[id, o.threadId, no, o.reason, o.prefix.sha256, prefix.sha256, at],
      ...[o.reason === 'compaction' ? String(before?.['id']) : null, opening?.sha256 ?? null],
      ...[JSON.stringify(o.labels), at],
    ]);
    if (before !== undefined) {
      t.prepare('UPDATE threads SET session_no = ? WHERE id = ?').run([no, o.threadId]);
      threadUpdated(t, o.threadId);
    }
    return {
      ...{ id, threadId: o.threadId, no, reason: o.reason, prefix: o.prefix, startedAt: at },
      opening: o.opening ?? null,
    };
  }

  /** When the words began that a compaction or a digest may still quote. What a purge took is no longer in the record. */
  since(threadId: string): number {
    const row = this.#p
      .store()
      .readTx((r) =>
        r
          .prepare(`SELECT max(started_at) AS at FROM sessions WHERE thread_id = ? AND reason = 'reset'`)
          .get([threadId]),
      );
    return typeof row?.['at'] === 'number' ? row['at'] : 0;
  }
}

const rowOf = (r: Reader, threadId: string) =>
  r
    .prepare(
      `SELECT s.* FROM sessions s JOIN threads t ON t.id = s.thread_id
       WHERE s.thread_id = ? AND s.session_no = t.session_no LIMIT 1`,
    )
    .get([threadId]);
function threadNo(r: Reader, threadId: string): number {
  const row = r.prepare('SELECT session_no FROM threads WHERE id = ?').get([threadId]);
  if (row === undefined) throw new XinuError('not_found', 'no such thread');
  return Number(row['session_no']);
}

/** Tells the apps of a change to the row of a thread. */
export function threadUpdated(t: Tx, threadId: string): void {
  const r = t.prepare('SELECT * FROM threads WHERE id = ?').get([threadId]);
  if (r === undefined) throw new XinuError('not_found', 'no such thread');
  const thread: ThreadRecord = {
    ...{ id: String(r['id']), bot: String(r['bot']), space: String(r['space']), title: String(r['title']) },
    ...{ sessionNo: Number(r['session_no']), labels: JSON.parse(String(r['labels'])) as Labels },
    createdAt: Number(r['created_at']),
    ...(r['model_choice'] === 'writing' ? { modelChoice: 'writing' } : {}),
    ...(typeof r['private_to'] === 'string' ? { privateTo: r['private_to'] } : {}),
    ...(typeof r['archived_at'] === 'number' ? { archivedAt: r['archived_at'] } : {}),
  };
  t.append({ type: 'thread.updated', threadId, payload: { thread } });
}
