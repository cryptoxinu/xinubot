import { sha256Hex } from '@xinu/proto/signing';
import type { Reader } from '../../engine/rows.ts';
import { digests } from '../../memory/tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { SkipReason } from './types.ts';

/** What became of a text the last time that it was brought. */
export type Before =
  | { was: 'new' }
  /** This same import has asked for it, before a stop cut it off. */
  | { was: 'asked'; proposalId: string }
  | { was: 'there'; proposalId?: string }
  | { was: 'gone'; reason: SkipReason; proposalId?: string };

/** What the imports have asked for so far (rule 18). It holds digests with a key of this installation, and no text. */
export class Keys {
  readonly #importId: string;
  readonly #now: () => number;

  constructor(importId: string, now: () => number) {
    this.#importId = importId;
    this.#now = now;
  }

  /** `target`: what it would become, and of which space. A name that depends on what is taken already is no part of it. */
  of(r: Reader, source: string, text: string, target: string): string {
    return digests(r)(sha256Hex(JSON.stringify([source, sha256Hex(text), target])));
  }

  before(r: Reader, key: string, root?: string): Before {
    const row = r
      .prepare(
        `SELECT i.import_id, i.proposal_id, p.state, p.target FROM import_items i
         LEFT JOIN proposals p ON p.id = i.proposal_id WHERE i.key = ?`,
      )
      .get([key]);
    if (row === undefined) return { was: 'new' };
    const { state } = row;
    const isMine = row['import_id'] === this.#importId;
    if (row['proposal_id'] === null) return { was: 'there' };
    const proposalId = String(row['proposal_id']);
    // A purge leaves the row of a proposal without its words.
    if (typeof state !== 'string' || row['target'] === '') return { was: 'gone', reason: 'forgotten' };
    if (root !== undefined && !String(row['target']).startsWith(`${root}/`)) return { was: 'new' };
    if (state === 'rejected') return { was: 'gone', reason: 'previously_rejected', proposalId };
    if (state === 'lapsed') return isMine ? { was: 'asked', proposalId } : { was: 'new' };
    return isMine ? { was: 'asked', proposalId } : { was: 'there', proposalId };
  }

  /** Up to which message an old conversation was read, and the digest of all of them. Null: nobody has written it down. */
  markOf(r: Reader, key: string): { count: number; digest: string } | null {
    const row = r.prepare('SELECT said_count, said_digest FROM import_items WHERE key = ?').get([key]);
    const { said_count: count, said_digest: digest } = row ?? {};
    return typeof count === 'number' && typeof digest === 'string' ? { count, digest } : null;
  }
  mark(t: Tx, key: string, count: number, digest: string): void {
    t.prepare('UPDATE import_items SET said_count = ?, said_digest = ? WHERE key = ?').run([
      ...[count, digest, key],
    ]);
  }

  /** How a conversation began that is known by where it stood. A purge writes that down as well. */
  putBegins(t: Tx, key: string, begins: readonly string[]): void {
    t.prepare('UPDATE import_items SET said_begins = ? WHERE key = ?').run([JSON.stringify(begins), key]);
  }

  put(t: Tx, key: string, proposalId: string | null): void {
    t.prepare(
      `INSERT INTO import_items (key, import_id, proposal_id, created_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET import_id = excluded.import_id, proposal_id = excluded.proposal_id,
         created_at = excluded.created_at`,
    ).run([key, this.#importId, proposalId, this.#now()]);
  }
}
