import { randomUUID } from 'node:crypto';
import type { JsonObject, Labels } from '@xinu/proto';
import { withDeadline } from '../clock.ts';
import { ownerZone } from '../engine/zone.ts';
import type { Logger } from '../log.ts';
import type { Clock } from '../ports.ts';
import type { Prefix } from '../prompt/types.ts';
import { type Entry, labelsOf, saidIn } from '../runtime/history.ts';
import type { Store, Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import type { Ledger } from './ledger.ts';
import { MOST_QUESTION } from './embed/one-question.ts';
import { isAcknowledgement, ownWords } from './pass/own-words.ts';
import { phrasesIn } from './pass/phrases.ts';
import { isAside, lastOfBot } from './pass/turns.ts';
import type { Capture } from './pass/capture.ts';
import type { Result } from './pass/apply.ts';
import { UNAVAILABLE, blockOf, fitting, tokensOf } from './retrieve/block.ts';
import { type Found, type HybridRetriever, LIMITS } from './retrieve/retriever.ts';
import { refsOf } from './retrieve/together.ts';
import { ASKED_IN_TALK } from './retrieve/unsettled.ts';
import { staysInside } from './rounds.ts';
import { masked } from './secrets.ts';
import { holds, plain } from './tombstones.ts';
import type { Embedder, Fact, Reader, RecallItem, RecallQuery, SpaceContext } from './types.ts';
import { markWanted } from './wanted.ts';

/** How long a turn waits for what the owner asked to be kept, so that the bot can say what became of it. */
const HELD_MS = 2_000;
/** How long the first questions after a start wait for the reading of what was said before it. */
const UNREAD_MS = 1_500;
const PREVIOUS = 300;

export interface TurnParts {
  clock: Clock;
  log: () => Logger;
  store: () => Store;
  ledger: Ledger;
  capture: () => Capture;
  retriever: HybridRetriever;
  embedder: () => Embedder;
  contextOf: (runId: string) => SpaceContext;
  /** The fixed part of the prompt of a session, as it was sent. */
  prefixOf: (blob: string) => Promise<Prefix>;
}
export interface Given {
  recall: string;
  labels: Labels;
}

/** What memory gives to a turn: the block of recalled things, and what became of "remember that" (rules 8, 11, 13 to 18). */
export class TurnRecall {
  readonly #p: TurnParts;
  /** The reading of what a stop left. Null when that is done. */
  #unread: Promise<void> | null | undefined;
  constructor(p: TurnParts) {
    this.#p = p;
  }

  async give(i: { runId: string; input: readonly Entry[] }): Promise<Given> {
    const { clock } = this.#p;
    const said = i.input.flatMap((e) => saidIn(e.parts));
    const asSaid = said.flatMap((s) => (s.by === 'owner' ? [s.text] : [])).join('\n');
    const own = masked(asSaid);
    // Without a word of the owner: the task of a run that nobody watches, or what was pasted.
    const words = own.trim() === '' ? masked(said.map((s) => s.text).join('\n')) : own;
    const text = words.slice(0, MOST_QUESTION);
    // Nothing is searched for a "go ahead", and yet it goes on with what the conversation began with (rules 11 and 13).
    const gated = text.trim() === '' || isAcknowledgement(text);
    let captured = '';
    if (!gated) {
      this.#p.embedder().wake();
      await this.#caughtUp();
      captured = await this.#captured(i.runId, own);
    }
    const from = clock.elapsed();
    const wait = { isOver: false };
    const late = (): Error => {
      wait.isOver = true;
      return new Error('recall took too long');
    };
    try {
      const work = this.#block(i.runId, { text, own, input: i.input, gated, wait });
      const { block, labels } = await withDeadline(clock, LIMITS.ms, work, late);
      return { recall: [captured, block].filter((s) => s !== '').join('\n'), labels };
    } catch (e) {
      this.#p.log().error('memory.recall', e, { run: i.runId, ms: Math.round(clock.elapsed() - from) });
      return { recall: [captured, UNAVAILABLE].filter((s) => s !== '').join('\n'), labels: NONE };
    }
  }

  /**
   * After a start, words that were said before it may not have been read yet. The first questions wait a moment for them,
   * and are answered without them when that takes longer.
   */
  async #caughtUp(): Promise<void> {
    const { capture, clock, log } = this.#p;
    if (this.#unread === null) return;
    this.#unread ??= capture()
      .redo()
      .catch((e: unknown) => log().error('memory.redo', e))
      .finally(() => (this.#unread = null))
      .then(() => undefined);
    await withDeadline(clock, UNREAD_MS, this.#unread, () => new Error('late')).catch(
      () => (this.#unread = null),
    );
  }

  /** `wait.isOver`: the turn has gone on without it, so nothing that it does may stay. */
  async #block(
    runId: string,
    o: { text: string; own: string; input: readonly Entry[]; gated: boolean; wait: { isOver: boolean } },
  ): Promise<{ block: string; labels: Labels }> {
    const { store, retriever, ledger, clock } = this.#p;
    const { gated } = o;
    const about = store().readTx((r) => aboutRun(r, runId));
    if (gated && !about.changed) {
      if (o.text.trim() !== '') store().tx((t) => this.#logged(t, { runId, text: o.text, items: [], gated }));
      return { block: '', labels: NONE };
    }
    let prefix = '';
    const reading = this.#prefixWithOld(about).then((text) => void (prefix = text));
    const ctx = this.#p.contextOf(runId);
    const untrusted = about.labels.untrusted || labelsOf(o.input).untrusted;
    // Of a clear need only the owner's own words speak, in a run that began with them (rule 34).
    const typed = ownWords([{ type: 'text', text: o.own, inputKind: 'typed' }]);
    const q: RecallQuery = {
      ...{ ctx, text: o.text, limit: LIMITS.items, maxTokens: LIMITS.tokens, purpose: 'auto' },
      ...(about.previous === '' ? {} : { previous: about.previous }),
      ...(ctx.askedBy === null ? {} : { onBehalfOf: ctx.askedBy }),
      ...(about.byOwner && typed.trim() !== '' ? { ownWords: { text: typed, untrusted } } : {}),
    };
    // Nothing waits between the search and the block, so that nobody reads what was taken from them meanwhile.
    const found = gated
      ? await reading.then((): Found => ({ items: [], by: 'words', asked: [], isCut: false }))
      : await retriever.find(q, undefined, reading);
    if (o.wait.isOver) return { block: '', labels: NONE };
    return store().tx((t) => {
      const zone = ownerZone(t);
      const now = this.#corrected(t, about, q, prefix);
      const shown = new Set(now.flatMap(refsOf));
      const all = [...now, ...found.items.filter((i) => !shown.has(i.ref))];
      const { items, isCut } = fitting(all, { ...FITS, zone });
      const given = new Set(items.flatMap(refsOf));
      const asked = found.asked.filter((ref) => given.has(ref));
      if (asked.length > 0) ledger.widen(t, asked, [ctx.bot], 'asked', runId);
      const asks = items.flatMap(({ unsettled: u }) => (u?.asks === 'talk' ? [u.cardId ?? ''] : []));
      for (const target of new Set(asks))
        ledger.audit(t, { op: ASKED_IN_TALK, target, origin: 'system', runId });
      if (about.byOwner && !gated)
        markWanted(t, { ctx, text: o.text, runId, stems: retriever.stems, now: clock.now() });
      if (items.length > 0 || o.text.trim() !== '') this.#logged(t, { runId, text: o.text, items, gated });
      const block = blockOf(items, zone, isCut || found.isCut);
      return { block, labels: items.map((i) => i.labels).reduce(unionLabels, NONE) };
    });
  }

  /** Holds the turn a little when the owner asks for something to be kept, and says only what has happened. */
  async #captured(runId: string, own: string): Promise<string> {
    const { store } = this.#p;
    if (!phrasesIn(own, { answersBot: false }).some((p) => p.class === 'fact')) return '';
    const threadId = store().readTx((r) =>
      r
        .prepare(
          'SELECT t.id FROM runs JOIN threads t ON t.id = runs.thread_id WHERE runs.id = ? AND t.private_to IS NULL',
        )
        .get([runId]),
    )?.['id'];
    if (typeof threadId !== 'string') return '';
    const kept = await this.#waited(threadId, runId);
    // Nothing of that is kept yet, and the bot must not say that it was (R-541).
    if (!store().readTx((r) => isAside(r, threadId, runId))) return kept;
    const aside = '<captured>not saved: the owner has first to say that this device is theirs</captured>';
    return kept === '' ? aside : `${kept}\n${aside}`;
  }
  async #waited(threadId: string, runId: string): Promise<string> {
    const { capture, clock } = this.#p;
    const late = new Error('late');
    try {
      const results = await withDeadline(clock, HELD_MS, capture().waiting(threadId, runId), () => late);
      return results.map((x) => `<captured>${SAYS[x.status]} ${x.id}</captured>`).join('\n');
    } catch (e) {
      if (e !== late) this.#p.log().error('memory.capture', e, { run: runId });
      return '<captured>still being saved</captured>';
    }
  }

  // -- What was corrected since the conversation read it (rule 11)

  /** The texts that this session began with, when something else has been said since of a fact that they could hold. */
  async #prefixWithOld(about: AboutRun): Promise<string> {
    if (about.session === null || !about.changed) return '';
    try {
      const { system } = await this.#p.prefixOf(about.session.prefix);
      return plain(system.map((s) => s.text).join('\n'));
    } catch (e) {
      this.#p.log().error('memory.prefix', e, { session: about.session.id });
      return '';
    }
  }
  #corrected(t: Reader, about: AboutRun, q: RecallQuery, prefix: string): RecallItem[] {
    if (about.session === null || !about.changed) return [];
    const { ledger, retriever } = this.#p;
    const { startedAt } = about.session;
    /** When each was told here last. */
    const read = new Map(
      t
        .prepare(
          `SELECT i.value ->> 'ref' AS ref, max(l.created_at) AS at FROM recall_log l JOIN runs r ON r.id = l.run_id, json_each(l.items) i
           WHERE r.thread_id = ? AND l.created_at >= ? GROUP BY ref`,
        )
        .all([q.ctx.threadId, startedAt])
        .map((x) => [String(x['ref']), Number(x['at'])]),
    );
    const next = changedSince(t, startedAt, q.ctx.space).flatMap((f) => {
      const old = plain(f.value);
      const isHere = f.thread === q.ctx.threadId;
      const kept = f.kind !== 'fact' && isHere && f.validFrom < startedAt;
      const seen = read.has(f.id) || kept || (old.length >= 3 && holds(prefix, old));
      const now = seen || isHere ? ledger.current(t, f.beside ?? f.id) : null;
      if (now === null || read.has(now.id)) return [];
      // Of two things that were both said in this talk nothing is news to it.
      if (!seen && threadOf(t, now) === q.ctx.threadId) return [];
      if (f.beside === null) return [now.id];
      // This bot may not know the other side. Then its own one comes again, once, and says that there is a doubt.
      return (read.get(f.id) ?? 0) > f.at ? [] : [now.id, f.id];
    });
    return retriever.factsOf(t, q, [...new Set(next)]).slice(0, LIMITS.items);
  }

  #logged(t: Tx, o: { runId: string; text: string; items: readonly RecallItem[]; gated: boolean }): void {
    const items = o.items.flatMap((i) =>
      refsOf(i).map((ref): JsonObject => ({ ref, kind: i.kind, score: i.score })),
    );
    const labels = o.items.map((i) => i.labels).reduce(unionLabels, NONE);
    const threadId = t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([o.runId])?.['thread_id'];
    // Of a chat that is private to a device not even the question is written down here (R-140).
    const text = staysInside(t, String(threadId)) ? '' : o.text;
    t.prepare(
      `INSERT INTO recall_log (id, run_id, query, gated, items, tokens, origin, labels, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'system', ?, ?)`,
    ).run([
      ...[`rcl_${randomUUID()}`, o.runId, text, o.gated ? 1 : 0, JSON.stringify(items)],
      ...[tokensOf(blockOf(o.items, 'UTC')), JSON.stringify(labels), this.#p.clock.now()],
    ]);
  }
}
const FITS = { limit: LIMITS.items, maxTokens: LIMITS.tokens };
const SAYS: Readonly<Record<Result['status'], string>> = {
  saved: 'saved:',
  known: 'already known:',
  closed: 'noted as over:',
  asked: 'not saved yet, the owner is asked on a card:',
  waiting: 'waits for the owner:',
};

const threadOf = (r: Reader, f: Fact): unknown =>
  r.prepare('SELECT thread_id FROM messages WHERE id = ?').get([f.source ?? ''])?.['thread_id'];

interface AboutRun {
  labels: Labels;
  previous: string;
  /** It began with words of the owner, who waits for the answer. */
  byOwner: boolean;
  session: { id: string; startedAt: number; prefix: string } | null;
  /** Something was replaced since the session began, or something else was said of it. */
  changed: boolean;
}
function aboutRun(r: Reader, runId: string): AboutRun {
  const run = r
    .prepare(
      `SELECT runs.*, t.labels AS marks FROM runs JOIN threads t ON t.id = runs.thread_id WHERE runs.id = ?`,
    )
    .get([runId]);
  const threadId = String(run?.['thread_id']);
  const s = r
    .prepare(
      'SELECT id, started_at, prefix_blob FROM sessions WHERE thread_id = ? ORDER BY session_no DESC LIMIT 1',
    )
    .get([threadId]);
  const session =
    s === undefined
      ? null
      : { id: String(s['id']), startedAt: Number(s['started_at']), prefix: String(s['prefix_blob']) };
  return {
    labels: run === undefined ? { ...NONE, untrusted: true } : (JSON.parse(String(run['marks'])) as Labels),
    previous: (lastOfBot(r, threadId, null)?.text ?? '').slice(-PREVIOUS),
    byOwner: run?.['source'] === 'owner' && run['attended'] === 1 && run['parent_id'] === null,
    session,
    changed: session !== null && changedSince(r, session.startedAt, String(run?.['space'])).length > 0,
  };
}

interface Changed {
  id: string;
  /** When that happened. */
  at: number;
  /** What stands beside it now and may not hold with it. Null: it ended. */
  beside: string | null;
  kind: string;
  scope: string;
  subject: string;
  predicate: string;
  value: string;
  validFrom: number;
  thread: string | null;
}
/** Rows that another has replaced since then, and those of which something else was said that is not settled. */
const changedSince = (r: Reader, since: number, space: string): Changed[] =>
  r
    .prepare(
      `SELECT f.id, c.beside, c.created_at AS at, f.kind, f.scope, f.subject, f.predicate, f.value, f.valid_from, m.thread_id FROM (
         SELECT target AS id, NULL AS beside, created_at FROM memory_audit WHERE op = 'replace' AND created_at >= $since
         UNION ALL SELECT older, newer, created_at FROM fact_rivals WHERE created_at >= $since
         UNION ALL SELECT newer, older, created_at FROM fact_rivals WHERE created_at >= $since) c
         JOIN facts f ON f.id = c.id LEFT JOIN messages m ON m.id = f.source_msg
       WHERE f.space IS NULL OR f.space = $space ORDER BY c.created_at DESC, f.n DESC LIMIT 200`,
    )
    .all({ since, space })
    .map((f) => ({
      ...{ id: String(f['id']), at: Number(f['at']), beside: f['beside'] as string | null },
      ...{ kind: String(f['kind']), scope: String(f['scope']) },
      ...{ subject: String(f['subject']), predicate: String(f['predicate']), value: String(f['value']) },
      ...{ validFrom: Number(f['valid_from']), thread: f['thread_id'] as string | null },
    }));
