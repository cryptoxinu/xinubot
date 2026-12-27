import type { Labels } from '@xinu/proto';
import type { IdPrefix } from '../../ids.ts';
import type { ModelRef, PictureShape } from '../../models/types.ts';
import type { Clock } from '../../ports.ts';
import type { Reader } from '../../engine/rows.ts';
import type { Store, Tx } from '../../store/index.ts';

export type PictureOp = 'make' | 'change';
export type MadeState = 'asked' | 'made' | 'refused' | 'failed' | 'lost';

/** What one picture is asked for with. */
export interface Wanted {
  op: PictureOp;
  prompt: string;
  shape: PictureShape | null;
  /** The digest of the picture to change. */
  source: string | null;
}
/** The call that asks. */
export interface Asker {
  space: string;
  threadId: string;
  runId: string;
  rootId: string;
  stepId: string;
}
export interface MadePicture {
  id: string;
  model: string;
  provider: string;
  blob: string;
  cardId: string;
  costMicro: number;
  name: string;
}
export interface LostPicture {
  provider: string;
  costMicro: number | null;
}
/** The number of the newest message: the clock can be put back, and what was said later still has a higher one. */
const NEWEST = '(SELECT ifnull(max(n), 0) FROM messages)';

/** The pictures that models were asked for, each with its words (X57). */
export class MadeRows {
  readonly #store: () => Store;
  readonly #clock: Clock;
  readonly #newId: (p: IdPrefix) => string;
  /** Those of this process that still wait. Any other `asked` row is of one that has ended meanwhile. */
  readonly #waiting = new Set<string>();

  constructor(o: { store: () => Store; clock: Clock; newId: (p: IdPrefix) => string }) {
    [this.#store, this.#clock, this.#newId] = [o.store, o.clock, o.newId];
  }

  /** Before the request leaves. The next model that is asked for the same picture takes the row over. */
  asked(id: string | null, w: Wanted, by: Asker, at: { ref: ModelRef; labels: Labels }): string {
    return this.#store().tx((t) => {
      const { provider, model } = at.ref;
      if (id !== null) {
        t.prepare('UPDATE made_pictures SET provider = ?, model = ? WHERE id = ?').run([provider, model, id]);
        return id;
      }
      const made = this.#newId('mpc');
      t.prepare(
        `INSERT INTO made_pictures (id, space, thread_id, run_id, root_id, step_id, op, prompt, shape, source_blob,
           provider, model, state, labels, created_at, after_n)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'asked', ?, ?, ${NEWEST})`,
      ).run([
        ...[made, by.space, by.threadId, by.runId, by.rootId, by.stepId, w.op],
        ...[t.clean(w.prompt, by.threadId), w.shape, w.source, provider, model],
        ...[JSON.stringify(at.labels), this.#clock.now()],
      ]);
      this.#waiting.add(made);
      return made;
    });
  }

  /** How it ended without a picture. */
  ended(id: string, o: { state: 'refused' | 'failed' | 'lost'; costMicro: number; why: string }): void {
    this.#waiting.delete(id);
    this.#store().tx((t) => {
      t.prepare(
        `UPDATE made_pictures SET state = ?, cost_micro = ?, why = ?, ended_at = ?, after_n = ${NEWEST}
         WHERE id = ? AND state = 'asked'`,
      ).run([o.state, o.costMicro, o.why, this.#clock.now(), id]);
    });
  }

  /** In the transaction of its card. */
  made(t: Tx, id: string, o: { blob: string; cardId: string; costMicro: number; ref: ModelRef }): void {
    this.#waiting.delete(id);
    t.prepare(
      `UPDATE made_pictures SET state = 'made', blob = ?, card_id = ?, cost_micro = ?, provider = ?, model = ?,
         ended_at = ? WHERE id = ?`,
    ).run([o.blob, o.cardId, o.costMicro, o.ref.provider, o.ref.model, this.#clock.now(), id]);
  }

  /**
   * The picture that this same call had made when the daemon ended, so that nobody pays for it twice: its card stands in the
   * chat, and no model has read of it.
   */
  unread(w: Wanted, by: Asker): MadePicture | null {
    return this.#store().tx((t) => {
      const row = t
        .prepare(
          `SELECT m.*, c.body ->> 'name' AS name FROM made_pictures m
             JOIN steps s ON s.id = m.step_id JOIN cards c ON c.id = m.card_id
           WHERE m.run_id = ? AND m.step_id <> ? AND m.state = 'made' AND s.status IN ('started', 'interrupted')
             AND m.op = ? AND m.prompt = ? AND m.shape IS ? AND m.source_blob IS ?
           ORDER BY m.rowid LIMIT 1`,
        )
        .get([by.runId, by.stepId, w.op, t.clean(w.prompt, by.threadId), w.shape, w.source]);
      if (row === undefined) return null;
      // From now on it is the picture of this call.
      t.prepare('UPDATE made_pictures SET step_id = ? WHERE id = ?').run([by.stepId, String(row['id'])]);
      return {
        ...{ id: String(row['id']), model: String(row['model']), provider: String(row['provider']) },
        ...{ blob: String(row['blob']), cardId: String(row['card_id']), name: String(row['name']) },
        costMicro: Number(row['cost_micro']),
      };
    });
  }

  /** One of this work that may have been paid and never came, unless the owner has written since. */
  lost(rootId: string): LostPicture | null {
    return this.#store().tx((t) => {
      const open = t
        .prepare("SELECT id FROM made_pictures WHERE root_id = ? AND state = 'asked'")
        .all([rootId])
        .map((r) => String(r['id']))
        .filter((id) => !this.#waiting.has(id));
      const end = t.prepare("UPDATE made_pictures SET state = 'lost', why = 'ended' WHERE id = ?");
      for (const id of open) end.run([id]);
      const row = t
        .prepare(
          `SELECT provider, cost_micro FROM made_pictures l WHERE root_id = ?1 AND state = 'lost' AND NOT EXISTS (
             SELECT 1 FROM messages m JOIN runs r ON r.id = m.run_id
             WHERE r.root_id = ?1 AND m.role = 'owner' AND m.source = 'owner' AND m.n > l.after_n)
           ORDER BY rowid DESC LIMIT 1`,
        )
        .get([rootId]);
      if (row === undefined) return null;
      const cost = row['cost_micro'];
      return { provider: String(row['provider']), costMicro: typeof cost === 'number' ? cost : null };
    });
  }
}

/** Whether this talk has a picture that a model has made. */
export const hasMade = (r: Reader, threadId: string): boolean =>
  r
    .prepare("SELECT 1 AS n FROM made_pictures WHERE thread_id = ? AND state = 'made' LIMIT 1")
    .get([threadId]) !== undefined;
/** With what words a picture of this talk was made, for whoever tells of its file. */
export const promptOf = (r: Reader, cardId: string): string | null => {
  const row = r.prepare('SELECT prompt FROM made_pictures WHERE card_id = ?').get([cardId]);
  return row === undefined ? null : String(row['prompt']);
};
