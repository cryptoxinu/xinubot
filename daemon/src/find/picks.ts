import { isDeepStrictEqual } from 'node:util';
import type { FileCandidate, Json, Labels } from '@xinu/proto';
import type { NewId } from '../ids.ts';
import type { Clock } from '../ports.ts';
import type { Row } from '../store/driver.ts';
import type { Tx } from '../store/index.ts';
import type { PastPick, FindQuery } from './types.ts';

type Reader = Pick<Tx, 'prepare'>;

/** A file that was chosen can be taken for so long (rule 14). */
export const PICK_MS = 10 * 60_000;
const KEEPS_MS = 30 * 24 * 60 * 60_000;
/** What was chosen before only ranks, so the newest are enough. */
const MOST_PAST = 500;

/** Where a chosen file goes. Of a draft: at which revision it was, and to whom it went then. */
export type Goal =
  { kind: 'chat' } | { kind: 'work' } | { kind: 'draft'; draftId: string; rev: number; audience: string };

/** One file of a search as its place told of it. A device is given its `id` and nothing else of it. */
export interface FileKey {
  id: string;
  source: string;
  selection?: string;
  ref: string;
  name: string;
  size: number;
  version?: string;
  digest?: string;
}
export interface Candidates {
  later?: { query: FindQuery; until: number; devices: { id: string; selection: string; waiting: boolean }[] };
  shown: FileCandidate[];
  /** Of every candidate, and of every version under one. */
  keys: FileKey[];
}
/** A search with what the owner did about it. */
export interface Search {
  id: string;
  space: string;
  threadId: string;
  runId: string;
  cardId: string | null;
  request: string;
  words: string[];
  goal: Goal;
  candidates: Candidates;
  searches: number;
  picked: (FileKey & { blob?: string }) | null;
  deviceId: string | null;
  pickedAt: number | null;
  until: number | null;
  usedAt: number | null;
  isNo: boolean;
  labels: Labels;
}
/** Whether what is chosen for the one goes where the other says: into the same draft, as it was then, to the same people. */
export const isSameGoal = (a: Goal, b: Goal): boolean => isDeepStrictEqual(a, b);
export type NewPick = Pick<
  Search,
  'space' | 'threadId' | 'runId' | 'request' | 'words' | 'goal' | 'candidates' | 'searches' | 'labels'
>;

const read = <T>(v: unknown): T => JSON.parse(String(v)) as T;
const maybe = <T extends string | number>(v: unknown): T | null => (v === null ? null : (v as T));
const pickOf = (r: Row): Search => ({
  ...{ id: String(r['id']), space: String(r['space']), threadId: String(r['thread_id']) },
  ...{ runId: String(r['run_id']), cardId: maybe<string>(r['card_id']), request: String(r['request']) },
  ...{ words: read<string[]>(r['words']), goal: read<Goal>(r['goal']) },
  ...{ candidates: read<Candidates>(r['candidates']), searches: Number(r['searches']) },
  picked: r['picked'] === null ? null : read<FileKey>(r['picked']),
  ...{ deviceId: maybe<string>(r['device_id']), pickedAt: maybe<number>(r['picked_at']) },
  ...{ until: maybe<number>(r['until']), usedAt: maybe<number>(r['used_at']) },
  ...{ isNo: r['is_no'] === 1, labels: read<Labels>(r['labels']) },
});
const one = (r: Reader, where: string, ...values: string[]): Search | null => {
  const row = r.prepare(`SELECT p.* FROM find_picks p ${where}`).get(values);
  return row === undefined ? null : pickOf(row);
};

/** The rows of `find_picks`: one for each request, whose card is open until the owner has said which file it is. */
export class Picks {
  readonly #o: { clock: Clock; newId: NewId };

  constructor(o: { clock: Clock; newId: NewId }) {
    this.#o = o;
  }

  byId = (r: Reader, id: string): Search | null => one(r, 'WHERE p.id = ?', id);
  ofCard = (r: Reader, cardId: string): Search | null =>
    one(r, 'WHERE p.card_id = ? ORDER BY p.id DESC LIMIT 1', cardId);
  /** The last search of a run in this conversation, whatever became of it. */
  lastOf = (r: Reader, runId: string, threadId: string): Search | null =>
    one(r, 'WHERE p.run_id = ? AND p.thread_id = ? ORDER BY p.id DESC LIMIT 1', runId, threadId);
  /** The search whose card this run still shows. */
  openOf = (r: Reader, runId: string): Search | null =>
    one(
      r,
      `JOIN cards c ON c.id = p.card_id WHERE p.run_id = ? AND c.state = 'open' AND p.picked IS NULL
       ORDER BY p.id DESC LIMIT 1`,
      runId,
    );
  /** Files that were chosen for a chat and had not come when the daemon ended. */
  unfinished = (r: Reader): Search[] =>
    r
      .prepare(
        `SELECT p.* FROM find_picks p JOIN cards c ON c.id = p.card_id
         WHERE p.picked IS NOT NULL AND p.used_at IS NULL AND c.state = 'open' ORDER BY p.id`,
      )
      .all()
      .map(pickOf);

  /**
   * Counts one more search of this run and gives its number, or null when it has had `most`. The run keeps the count, so
   * neither a search that left no row nor a new start of the daemon begins it again.
   */
  countSearch(t: Tx, runId: string, most: number): number | null {
    const { changes } = t
      .prepare('UPDATE runs SET file_searches = file_searches + 1 WHERE id = ? AND file_searches < ?')
      .run([runId, most]);
    if (changes === 0) return null;
    return Number(t.prepare('SELECT file_searches FROM runs WHERE id = ?').get([runId])?.['file_searches']);
  }

  add(t: Tx, n: NewPick): Search {
    this.#tidy(t, n.space);
    const id = this.#o.newId('fpk');
    t.prepare(
      `INSERT INTO find_picks (id, space, thread_id, run_id, request, words, goal, candidates, searches, labels, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run([
      ...[id, n.space, n.threadId, n.runId, n.request, JSON.stringify(n.words), JSON.stringify(n.goal)],
      ...[JSON.stringify(n.candidates), n.searches, JSON.stringify(n.labels), this.#o.clock.now()],
    ]);
    return this.#there(t, id);
  }
  /** Another search for the same request. Its candidates have ids of their own, so an old tap means none of them. */
  again(t: Tx, id: string, n: NewPick): Search {
    t.prepare(
      'UPDATE find_picks SET request = ?, words = ?, goal = ?, candidates = ?, searches = ?, labels = ? WHERE id = ?',
    ).run([
      ...[n.request, JSON.stringify(n.words), JSON.stringify(n.goal), JSON.stringify(n.candidates)],
      ...[n.searches, JSON.stringify(n.labels), id],
    ]);
    return this.#there(t, id);
  }
  shownOn(t: Tx, id: string, cardId: string): void {
    t.prepare('UPDATE find_picks SET card_id = ? WHERE id = ?').run([cardId, id]);
  }
  /** What the owner has tapped. Nobody else makes one, and it holds for ten minutes and for one use. */
  picked(t: Tx, id: string, key: FileKey, deviceId: string): Search {
    const now = this.#o.clock.now();
    t.prepare(
      'UPDATE find_picks SET picked = ?, device_id = ?, picked_at = ?, until = ?, used_at = NULL WHERE id = ?',
    ).run([JSON.stringify(key), deviceId, now, now + PICK_MS, id]);
    return this.#there(t, id);
  }
  /** "None of these", of the files that the card showed. */
  none(t: Tx, p: Search, shown: readonly string[], deviceId: string): void {
    const seen = p.candidates.shown.filter((c) => shown.includes(c.id));
    const ids = new Set(seen.map((c) => c.id));
    const left: Candidates = { shown: seen, keys: p.candidates.keys.filter((k) => ids.has(k.id)) };
    t.prepare(
      'UPDATE find_picks SET is_no = 1, picked_at = ?, device_id = ?, candidates = ? WHERE id = ?',
    ).run([this.#o.clock.now(), deviceId, JSON.stringify(left), p.id]);
  }
  /** `file`: as it lies in the chat now. A document that was printed has another name there than at its place. */
  used(t: Tx, p: Search, file: { blob: string; name: string }): void {
    t.prepare('UPDATE find_picks SET used_at = ?, picked = ? WHERE id = ?').run([
      ...[this.#o.clock.now(), JSON.stringify({ ...p.picked, ...file }), p.id],
    ]);
  }
  /** It could not be had, so the owner is asked again: with these files, of which each may be known anew. */
  reopen(t: Tx, p: Search, candidates: Candidates): Search {
    t.prepare(
      `UPDATE find_picks SET candidates = ?, picked = NULL, device_id = NULL, picked_at = NULL, until = NULL WHERE id = ?`,
    ).run([JSON.stringify(candidates), p.id]);
    return this.#there(t, p.id);
  }

  /** What the owner chose in this space before. Of a private conversation only that one knows. */
  past(r: Reader, { space, threadId }: { space: string; threadId: string }): PastPick[] {
    return r
      .prepare(
        `SELECT p.* FROM find_picks p JOIN threads t ON t.id = p.thread_id
         WHERE p.space = ? AND p.picked_at IS NOT NULL AND (t.private_to IS NULL OR t.id = ?)
         ORDER BY p.created_at DESC, p.id DESC LIMIT ${MOST_PAST}`,
      )
      .all([space, threadId])
      .map(pickOf)
      .flatMap((p) => {
        const files = p.isNo ? p.candidates.keys : p.picked === null ? [] : [p.picked];
        // Once it was taken it lies in a chat as well, where it is known by its bytes.
        const taken = p.picked?.blob;
        return files.map(({ source, ref, digest = taken }) => ({
          ...{ source, ref, words: p.words, at: p.pickedAt ?? 0, isNo: p.isNo },
          ...(digest === undefined ? {} : { digest }),
        }));
      });
  }

  /** At the next search and by no timer: what nobody chose from for a month, and what is too old to rank with. */
  #tidy(t: Tx, space: string): void {
    const old = t
      .prepare(
        `SELECT p.id, p.card_id, c.state FROM find_picks p LEFT JOIN cards c ON c.id = p.card_id
         WHERE p.space = ?1 AND (p.picked_at IS NULL AND p.created_at < ?2 OR p.id IN (
           SELECT id FROM find_picks WHERE space = ?1 AND picked_at IS NOT NULL
           ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ${MOST_PAST}))`,
      )
      .all([space, this.#o.clock.now() - KEEPS_MS]);
    for (const { id, card_id: card, state } of old) {
      if (state === 'open') t.updateCard(String(card), { state: 'expired' });
      t.prepare('DELETE FROM find_picks WHERE id = ?').run([String(id)]);
    }
  }
  #there(r: Reader, id: string): Search {
    const p = this.byId(r, id);
    if (p === null) throw new Error('the row of a search is gone');
    return p;
  }
}
export const asJson = (v: unknown): Json => JSON.parse(JSON.stringify(v)) as Json;
