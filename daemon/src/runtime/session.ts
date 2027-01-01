import { randomUUID } from 'node:crypto';
import type { Labels } from '@xinu/proto';
import { BEGIN_RUNS } from '../bots/delegation/rights.ts';
import { isBelow } from '../engine/links.ts';
import type { Run } from '../engine/types.ts';
import { XinuError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { automationForbidsTools } from '../policy/settings.ts';
import type { Clock, Redactor } from '../ports.ts';
import { type PrefixTexts, assemble } from '../prompt/assemble.ts';
import type { Prefix, PromptSources } from '../prompt/types.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { threadRecord } from '../store/thread-record.ts';
import { unionLabels } from '../store/tx.ts';
import { jsonBlob, readJson } from '../tools/stored.ts';
import type { Tool } from '../tools/types.ts';
import { versioned } from './context.ts';
import type { Entry } from './history.ts';

export type SessionReason = 'new' | 'idle' | 'reset' | 'compaction' | 'purge';

/** `sessions.observation_blob`: what stands between the prefix and the first step of the session. */
export interface Opening {
  v: 2;
  /** The lines of the log or digest alone. The next compaction adds to them. */
  notes: string;
  /** The owner's own words that no longer stand in the conversation, newest first, as far as their room goes. */
  words: OwnWords[];
  /** The notes, as the first entry when there are any, and what stays as it was. */
  entries: Entry[];
  /** The whole of each text that was cut in them. The session has a reference to it. */
  holds?: string[];
}
export interface OwnWords {
  at: number;
  text: string;
  /** The owner stopped the run that had read them. */
  stopped?: true;
}

export interface Session {
  id: string;
  threadId: string;
  no: number;
  reason: SessionReason;
  prefix: Prefix;
  startedAt: number;
  /** The last event before the newest reset: what is older belongs to another conversation. */
  fromSeq: number;
  opening: Opening | null;
}

export interface BuiltPrefix {
  prefix: Prefix;
  /** Of all its texts together. */
  labels: Labels;
}

type Reader = Pick<Tx, 'prepare'>;

export interface SessionParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  blobs: () => BlobStore;
  sources: () => PromptSources;
  redactor?: () => Redactor;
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
      fromSeq: Number(row['from_seq']),
      prefix: await readJson<Prefix>(blobs, String(row['prefix_blob'])),
      opening:
        typeof observation === 'string' ? versioned(await readJson<Opening>(blobs, observation)) : null,
    };
  }

  /** Where the conversation of a thread begins, also when a purge has taken the blobs of its session. */
  fromSeq(threadId: string): number {
    return Number(this.#p.store().readTx((r) => rowOf(r, threadId))?.['from_seq'] ?? 0);
  }

  /** Builds the prefix of a new session from the files as they are now, with the labels that the session begins with. */
  async build(bot: string, space: string, run?: Run): Promise<BuiltPrefix> {
    const { sources, harness, log } = this.#p;
    const s = sources();
    const [owner, identity, memory, indexes] = await Promise.all([
      s.owner(),
      s.bot(bot, space),
      s.memory(bot, space),
      s.indexes(bot, space),
    ]);
    const texts: PrefixTexts = {
      ...{ harness, profile: owner.profile, standing: owner.standing },
      ...{ soul: identity.soul, voiceCard: identity.voiceCard },
      ...{ memory: memory.memory, spaceIndex: memory.spaceIndex },
      ...{ skills: indexes.skills, connectors: indexes.connectors },
    };
    const withoutTools = run !== undefined && this.#p.store().readTx((r) => automationForbidsTools(r, run));
    const { core, pinned } = s.tools(bot);
    // Nobody passes on what was given to them, so they are not shown how (the executor refuses it as well).
    const isGiven = run !== undefined && isBelow(run);
    const may = ({ name }: Tool): boolean => !isGiven || !BEGIN_RUNS.has(name);
    const { prefix, over } = assemble({
      tools: withoutTools ? { core: [], pinned: [] } : { core: core.filter(may), pinned: pinned.filter(may) },
      texts,
    });
    if (over.length > 0) log().info('prompt.over', { bot, parts: over.join(), ...prefix.tokens });
    const labels = [owner, identity, memory, indexes].map((x) => x.labels).reduce(unionLabels);
    return { prefix, labels };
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
    // Many things can have one time, and each event has a number of its own.
    const fromSeq = o.reason === 'reset' ? headOf(t) : Number(before?.['from_seq'] ?? 0);
    const id = `ses_${randomUUID()}`;
    const about = { origin: 'agent', labels: o.labels } as const;
    const prefix = jsonBlob(blobs(), o.prefix, about);
    prefix.put(t);
    // It is made of what a run has in its memory, and a part of that may be in the vault since.
    const begins =
      this.#p.redactor?.().withoutWithheld(o.opening, { thread: o.threadId, inMemory: true }) ?? o.opening;
    const opening = begins === undefined ? null : jsonBlob(blobs(), begins, about);
    opening?.put(t);
    t.prepare(
      `INSERT INTO sessions (id, thread_id, session_no, reason, prefix_sha, prefix_blob, started_at, compacted_from,
         observation_blob, labels, created_at, from_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[id, o.threadId, no, o.reason, o.prefix.sha256, prefix.sha256, at],
      ...[o.reason === 'compaction' ? String(before?.['id']) : null, opening?.sha256 ?? null],
      ...[JSON.stringify(o.labels), at, fromSeq],
    ]);
    if (before !== undefined) {
      t.prepare('UPDATE threads SET session_no = ? WHERE id = ?').run([no, o.threadId]);
      threadUpdated(t, o.threadId);
    }
    return {
      ...{ id, threadId: o.threadId, no, reason: o.reason, prefix: o.prefix, startedAt: at, fromSeq },
      opening: o.opening ?? null,
    };
  }
}

const headOf = (r: Reader): number =>
  Number(r.prepare('SELECT ifnull(max(seq), 0) AS n FROM events').get([])?.['n']);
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
  t.append({ type: 'thread.updated', threadId, payload: { thread: threadRecord(r) } });
}
