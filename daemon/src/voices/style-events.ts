import type { Labels } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { textOf } from '../bots/import/registry.ts';
import type { idMaker } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { BlobStore, Store, Tx } from '../store/index.ts';
import { changedSentences, changedShare } from './diff.ts';
import type { Edit } from './learning.ts';
import type { Correction } from './lessons.ts';
import { sameHandle } from './relations.ts';
import { aboutStyle, lastingIn } from './remarks.ts';
import type { Draft } from './types.ts';

export type StyleKind = 'accepted' | 'edited' | 'rewritten' | 'discarded';
/** From this share on it is another text (rule 14). */
const REWRITTEN = 0.5;
const DAY = 86_400_000;
/** What was corrected longer ago is in the card by then, or was nothing that comes back. */
const LEARNS_FOR = 30 * DAY;
const MOST_LESSONS = 6;
const MOST_SAID = 300;
const PLAIN = 'text/plain; charset=utf-8';

/** What the owner did to a draft. The one thing that a voice learns from beside the owner's own messages. */
export interface StyleEvents {
  /**
   * One row for each text of a model, written again as the owner goes on. `final` is the owner's text. Of `said` only
   * what is about the writing is kept.
   */
  record(t: Tx, d: Draft, kind: StyleKind, final?: { text: string; blob: string }, said?: string): void;
  /** Whoever a draft does not go to any more was told nothing by it, and its corrections are not about them. */
  narrow(t: Tx, d: Draft): void;
  /** The words of a draft are purged, and what was learned from them goes along. */
  forget(t: Tx, draftId: string): void;
  /** The number on the voice's screen (L25a). It opens and closes nothing. */
  counts(voice: string): { sent: number; unchanged: number };
}

export class StoredStyleEvents implements StyleEvents {
  readonly #o: {
    clock: Clock;
    newId: ReturnType<typeof idMaker>;
    store: () => Store;
    blobs: () => BlobStore;
  };
  constructor(o: {
    clock: Clock;
    newId: ReturnType<typeof idMaker>;
    store: () => Store;
    blobs: () => BlobStore;
  }) {
    this.#o = o;
  }

  record(t: Tx, d: Draft, kind: StyleKind, final?: { text: string; blob: string }, about?: string): void {
    // What stands in a chat that is private to one device is read by nothing else (R-140).
    const thread = t.prepare('SELECT private_to FROM threads WHERE id = ?').get([d.threadId]);
    const card = t.prepare('SELECT labels FROM cards WHERE id = ?').get([d.cardId]);
    if (thread === undefined || typeof thread['private_to'] === 'string') return;
    const draftBlob = d.lint.modelTextBlob;
    const modelText = d.context.modelText;
    if (modelText === '' || draftBlob.startsWith('purged:')) return;
    const said = about === undefined ? null : aboutStyle(about);
    // Taken from all that they said: what is kept does not show that something was dropped.
    const rule = about === undefined ? null : lastingIn(about);
    const share = final === undefined ? null : changedShare(modelText, final.text);
    const settled: StyleKind =
      kind === 'edited' || kind === 'accepted'
        ? share === null || share === 0
          ? 'accepted'
          : share < REWRITTEN
            ? 'edited'
            : 'rewritten'
        : kind;
    const before = t
      .prepare(
        'SELECT id, draft_blob, final_blob, recipients FROM style_events WHERE draft_id = ? AND draft_blob = ?',
      )
      .get([d.id, draftBlob]);
    const { blobs } = this.#o;
    const drop = (sha: unknown): void => {
      if (typeof sha === 'string' && !sha.startsWith('purged:')) blobs().dropRef(t, sha);
    };
    // An edit that was taken back is none.
    const isNone = kind === 'edited' && settled === 'accepted';
    if (final !== undefined && !isNone) blobs().addRef(t, final.blob);
    if (before !== undefined && (final !== undefined || isNone)) drop(before['final_blob']);
    if (isNone) {
      if (before === undefined) return;
      drop(before['draft_blob']);
      t.prepare('DELETE FROM style_events WHERE id = ?').run([String(before['id'])]);
      return;
    }
    const diff =
      final === undefined && said === null
        ? null
        : JSON.stringify({
            ...(final === undefined ? {} : changedSentences(modelText, final.text)),
            ...(said === null ? {} : { said: said.slice(0, MOST_SAID) }),
            ...(rule === null ? {} : { rule: rule.slice(0, MOST_SAID) }),
          });
    const now = this.#o.clock.now();
    // Those that the model wrote for and that it is still for. Who came or went in between has not read both texts.
    const those = before === undefined ? d.context.writtenFor : handlesIn(before['recipients']);
    const readers = JSON.stringify(
      those.filter((h) => d.context.recipients.some((r) => sameHandle(r.handle, h))),
    );
    if (before !== undefined) {
      t.prepare(
        `UPDATE style_events SET kind = ?, final_blob = ifnull(?, final_blob), diff = ifnull(?, diff),
           changed_share = ifnull(?, changed_share), recipients = ?, created_at = ? WHERE id = ?`,
      ).run([settled, final?.blob ?? null, diff, share, readers, now, String(before['id'])]);
      return;
    }
    // A draft keeps the bytes of its text alone, and this row those that it is about.
    const labels = JSON.parse(String(card?.['labels'])) as Labels;
    blobs().putIn(t, Buffer.from(modelText), { mediaType: PLAIN, origin: 'agent', labels });
    blobs().addRef(t, draftBlob);
    t.prepare(
      `INSERT INTO style_events (id, draft_id, run_id, bot, space, channel, kind, voice, voice_version, exemplar_ids,
         model, model_revision, draft_blob, final_blob, diff, changed_share, recipient_audience, recipients, lint, origin,
         labels, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'owner', ?, ?)`,
    ).run([
      ...[this.#o.newId('sty'), d.id, d.runId, d.bot, d.space, d.channel, settled, d.voice, d.voiceVersion],
      ...[
        JSON.stringify(d.exemplarIds),
        d.model,
        d.modelRevision,
        draftBlob,
        final?.blob ?? null,
        diff,
        share,
      ],
      ...[d.threadAudience ?? d.context.recipients[0]?.audience ?? 'unknown', readers],
      ...[JSON.stringify(d.lint), JSON.stringify(labels), now],
    ]);
  }

  narrow(t: Tx, d: Draft): void {
    const rows = t.prepare('SELECT id, recipients FROM style_events WHERE draft_id = ?').all([d.id]);
    for (const row of rows) {
      const those = handlesIn(row['recipients']);
      const left = those.filter((h) => d.context.recipients.some((r) => sameHandle(r.handle, h)));
      if (left.length === those.length) continue;
      t.prepare('UPDATE style_events SET recipients = ? WHERE id = ?').run([
        ...[JSON.stringify(left), String(row['id'])],
      ]);
    }
  }

  forget(t: Tx, draftId: string): void {
    const rows = t
      .prepare('SELECT draft_blob, final_blob FROM style_events WHERE draft_id = ?')
      .all([draftId]);
    for (const sha of rows.flatMap((r) => [r['draft_blob'], r['final_blob']]))
      if (typeof sha === 'string' && !sha.startsWith('purged:')) this.#o.blobs().dropRef(t, sha);
    t.prepare('DELETE FROM style_events WHERE draft_id = ?').run([draftId]);
  }

  counts(voice: string): { sent: number; unchanged: number } {
    const row = this.#o.store().readTx((r) =>
      r
        .prepare(
          `SELECT count(*) AS sent, coalesce(sum(e.kind = 'accepted'), 0) AS unchanged FROM style_events e
           JOIN drafts d ON d.id = e.draft_id WHERE e.voice = ? AND d.state = 'sent' AND e.kind <> 'discarded'
             AND e.draft_blob = d.lint ->> 'modelTextBlob'`,
        )
        .get([voice]),
    );
    return { sent: Number(row?.['sent']), unchanged: Number(row?.['unchanged']) };
  }

  /**
   * For the weekly look: each draft of a voice that the owner changed since, with both texts. One that was never sent
   * from here counts too: its owner may have copied it.
   */
  async edits(voice: string, since: number): Promise<Edit[]> {
    const rows = this.#o.store().readTx((r) =>
      r
        .prepare(
          `SELECT id, draft_blob, final_blob, recipients, labels ->> 'untrusted' AS tainted FROM style_events e
           WHERE voice = ?1 AND kind <> 'accepted' AND final_blob IS NOT NULL AND created_at > ?2
             AND created_at = (SELECT max(created_at) FROM style_events x WHERE x.draft_id = e.draft_id
               AND x.final_blob IS NOT NULL) ORDER BY id`,
        )
        .all([voice, since]),
    );
    const found = await Promise.all(
      rows.map(async (row) => {
        const [draft, final] = await Promise.all([
          this.#text(row['draft_blob']),
          this.#text(row['final_blob']),
        ]);
        if (draft === null || final === null) return [];
        const handles = handlesIn(row['recipients']);
        return [{ id: String(row['id']), draft, final, handles, tainted: row['tainted'] === 1 }];
      }),
    );
    return found.flat();
  }
  async #text(sha: unknown): Promise<string | null> {
    if (typeof sha !== 'string' || sha.startsWith('purged:')) return null;
    try {
      return await textOf(this.#o.blobs(), sha);
    } catch {
      // A purge took it in this moment. Then there is nothing to learn from it.
      return null;
    }
  }

  /** The owner's last corrections in one voice of one space, the newest first. */
  async corrections(space: string, voice: string): Promise<Correction[]> {
    const rows = this.#o.store().readTx((r) => lastCorrections(r, space, voice, this.#o.clock.now()));
    const found = await Promise.all(
      rows.map(async (row): Promise<Correction[]> => {
        const [draft, final] = await Promise.all([
          this.#text(row['draft_blob']),
          this.#text(row['final_blob']),
        ]);
        const { said, rule } = JSON.parse(typeof row['diff'] === 'string' ? row['diff'] : '{}') as {
          said?: string;
          rule?: string;
        };
        if (draft === null || (final === null && said === undefined)) return [];
        const labels = JSON.parse(String(row['labels'])) as Labels;
        return [
          {
            ...{ draft, handles: handlesIn(row['recipients']), tainted: labels.untrusted, labels },
            ...(final === null ? {} : { final }),
            ...(said === undefined ? {} : { said }),
            ...(rule === undefined ? {} : { rule }),
          },
        ];
      }),
    );
    return found.flat();
  }
}

const handlesIn = (json: unknown): string[] => JSON.parse(String(json)) as string[];
const lastCorrections = (r: Reader, space: string, voice: string, now: number): Record<string, unknown>[] =>
  r
    .prepare(
      `SELECT e.draft_blob, e.final_blob, e.diff, e.labels, e.recipients
       FROM style_events e JOIN drafts d ON d.id = e.draft_id
       WHERE e.space = ? AND e.voice = ? AND e.kind <> 'accepted' AND e.created_at > ?
         AND (e.final_blob IS NOT NULL OR e.diff IS NOT NULL) AND d.context <> '{}'
       ORDER BY e.created_at DESC, e.id DESC LIMIT ?`,
    )
    .all([space, voice, now - LEARNS_FOR, MOST_LESSONS]);
