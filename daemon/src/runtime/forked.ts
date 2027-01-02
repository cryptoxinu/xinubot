import type { Labels } from '@xinu/proto';
import { ownerZone } from '../engine/zone.ts';
import { type Fork, forkOf } from '../store/forks.ts';
import type { Tx } from '../store/index.ts';
import { unionLabels } from '../store/tx.ts';
import { NONE } from '../tools/labels.ts';
import { type Entry, bare, labelsOf, noted, tokensOf, userEntry } from './history.ts';
import { ROWS, entriesFromRows } from './input.ts';
import { MOST_OWNER_WORDS } from './limits.ts';
import { notesOf, shortened, showNotes, withAdded } from './log.ts';
import { ownWords, plainNotes } from './notes.ts';
import type { OpeningParts } from './opening.ts';
import { asText } from './pictures.ts';
import type { Opening } from './session.ts';

/*
 * A talk that goes on from another one. It holds no copy of what was said there: its first session is made from the
 * messages of the old talk as they are when the owner first writes, and so is every later one that has to begin from the
 * messages. What was forgotten there by then, or has gone into the vault, never comes here.
 */

type Reader = Pick<Tx, 'prepare'>;

/** So much of it stands there word for word. What was said before that is told in short. */
const WHOLE_TOKENS = 12_000;
const SHORT_TOKENS = 1_500;

const GOES_ON =
  ': the owner began this talk to go on from a certain point of an earlier one. What follows was said there, up to that point. What came after it is not known here. What was still under way there goes on there: do not take it up here unless the owner asks for it.';
const NOTHING_LEFT =
  ': the owner began this talk to go on from an earlier one, but nothing of what was said there is left. When the owner refers to it, say that it is gone, and ask.';

/**
 * What the words of a talk may carry up to a moment: all that it had read by then. A step has what the talk had when it
 * began, so what the last one before that moment brought stands with the first one after it, or with the talk itself.
 *
 * A step has a time alone. When something came before that moment with a later time, the clock was put back, and the times
 * do not say any more what had been read by then: all of the talk counts.
 */
export function labelsBy(r: Reader, { threadId, seq, at }: Pick<Fork, 'threadId' | 'seq' | 'at'>): Labels {
  const wasPutBack = r
    .prepare('SELECT 1 AS n FROM events WHERE thread_id = ? AND seq < ? AND at > ? LIMIT 1')
    .get([threadId, seq, at]);
  const by = wasPutBack === undefined ? at : Number.MAX_SAFE_INTEGER;
  const steps = r
    .prepare(
      `SELECT DISTINCT s.labels FROM runs r JOIN steps s ON s.run_id = r.id WHERE r.thread_id = ?1 AND s.started_at <= ifnull((
         SELECT min(x.started_at) FROM runs y JOIN steps x ON x.run_id = y.id
         WHERE y.thread_id = ?1 AND x.started_at > ?2), ?2)`,
    )
    .all([threadId, by])
    .map((s) => JSON.parse(String(s['labels'])) as Labels);
  const talk = r
    .prepare(
      `SELECT labels,
         EXISTS (SELECT 1 FROM runs r JOIN steps s ON s.run_id = r.id WHERE r.thread_id = t.id AND s.started_at > ?2)
           AND NOT EXISTS (SELECT 1 FROM runs r WHERE r.thread_id = t.id AND r.created_at <= ?2
             AND r.detail_gone_at IS NOT NULL) AS known
       FROM threads t WHERE t.id = ?1`,
    )
    .get([threadId, by]);
  // Of a run whose steps have expired nobody knows any more what it had read by then, so all of the talk counts.
  const all =
    talk === undefined || talk['known'] === 1 ? NONE : (JSON.parse(String(talk['labels'])) as Labels);
  return steps.reduce(unionLabels, all);
}

/** The last event before the newest reset that a talk had by then. */
export const resetBefore = (r: Reader, threadId: string, seq: number): number =>
  Number(
    r
      .prepare('SELECT ifnull(max(from_seq), 0) AS seq FROM sessions WHERE thread_id = ? AND from_seq < ?')
      .get([threadId, seq])?.['seq'] ?? 0,
  );

/**
 * What was said in the talks that this one goes on from, oldest first: of each up to where the next one left it, and
 * `ROWS` messages at most in all, however long the line of them is. Null for a talk that began by itself. `since`: the event
 * of each of these talks after which it is wanted.
 */
export function entriesBefore(
  r: Reader,
  threadId: string,
  since: (threadId: string) => number = () => 0,
): Entry[] | null {
  let fork = forkOf(r, threadId);
  if (fork === null) return null;
  const bot = String(r.prepare('SELECT bot FROM threads WHERE id = ?').get([threadId])?.['bot'] ?? '');
  let found: Entry[] = [];
  while (fork !== null && found.length < ROWS) {
    const { threadId: from, seq }: Fork = fork;
    const after = resetBefore(r, from, seq);
    const about = labelsBy(r, fork);
    const o = {
      ...{ threadId: from, after: Math.max(after, since(from)), upTo: seq, about, bot },
      forked: { most: ROWS - found.length },
    };
    found = [...entriesFromRows(r, o), ...found];
    // There it began anew after that, so what it went on from itself was over.
    fork = after > 0 ? null : forkOf(r, from);
  }
  return found;
}

/** Where the last runs begin that have room together. The last of them stays whole, however long it is. */
function lastRuns(entries: readonly Entry[], tokens: number): number {
  let left = tokens;
  let cut = entries.length;
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i] as Entry;
    left -= tokensOf([e]);
    if (left < 0 && cut < entries.length) break;
    if (entries[i - 1]?.run !== e.run) cut = i;
  }
  return cut;
}

/** What the first session of such a talk begins with. No model is asked for it. Null for a talk that began by itself. */
export function openingOfFork(
  p: Pick<OpeningParts, 'clock' | 'store' | 'noteOf'>,
  threadId: string,
): Opening | null {
  const { said, zone } = p.store().readTx((r) => ({ said: entriesBefore(r, threadId), zone: ownerZone(r) }));
  if (said === null) return null;
  const entries = said.map((e) => bare(asText(e, (blob) => p.noteOf(blob, threadId))));
  if (entries.length === 0)
    return { v: 2, notes: '', words: [], entries: [userEntry(noted('notes', NOTHING_LEFT, NONE))] };
  const cut = lastRuns(entries, WHOLE_TOKENS);
  const [gone, whole] = [entries.slice(0, cut), entries.slice(cut)];
  const lines = gone.length === 0 ? notesOf() : plainNotes(gone, { now: p.clock.now(), zone });
  const notes = showNotes(shortened(withAdded(notesOf(), lines), SHORT_TOKENS));
  const text = `${GOES_ON}${notes === '' ? '' : `\nWhat was said there before that, in short:\n${notes}`}`;
  return {
    ...{ v: 2, notes },
    words: ownWords(gone, { earlier: [], tokens: MOST_OWNER_WORDS, zone }),
    // The notes may quote anything that they shorten.
    entries: [userEntry(noted('notes', text, labelsOf(gone))), ...whole],
  };
}
