import { createHash } from 'node:crypto';
import type { Reader } from '../../../engine/rows.ts';
import { namesToAsk, openingNames } from './begins.ts';
import type { SeenChat } from './counted.ts';
import { goneOf, isAnyGone, isIn, shortOf } from './gone.ts';
import { Reach, asRead } from './reach.ts';
import type { OldMessage } from './recognise.ts';

/** So many bytes of a digest stand for each message. */
const SIZE = 8;

/** For each message a digest of all up to there: where two of them agree, they agree on all that comes before as well. */
function trailOf(said: readonly OldMessage[]): Buffer {
  const all = createHash('sha256');
  const trail = Buffer.alloc(said.length * SIZE);
  for (const [n, m] of said.entries()) {
    all.update(asRead(m));
    all
      .copy()
      .digest()
      .copy(trail, n * SIZE, 0, SIZE);
  }
  return trail;
}
/** Whether the one is how the other begins. */
function doAgree(a: Buffer, b: Buffer): boolean {
  const end = Math.min(a.length, b.length);
  return a.subarray(end - SIZE, end).equals(b.subarray(end - SIZE, end));
}

/**
 * For which conversation each key stands in one import. Some old assistants call every conversation the same, so two files
 * can have one key and say different things. The first one has it, and the other one is a conversation of its own.
 */
export class Claims {
  readonly #trails = new Map<string, Buffer>();

  has(key: string): boolean {
    return this.#trails.has(key);
  }
  /** Whether the key stands for a conversation that goes another way than this one. */
  differs(key: string, said: readonly OldMessage[]): boolean {
    const there = this.#trails.get(key);
    return there !== undefined && !doAgree(there, trailOf(said));
  }
  /** Takes the key for this conversation. False: it stands for another one. */
  takes(key: string, said: readonly OldMessage[]): boolean {
    const [there, trail] = [this.#trails.get(key), trailOf(said)];
    if (there !== undefined && !doAgree(there, trail)) return false;
    if (there === undefined || trail.length > there.length) this.#trails.set(key, trail);
    return true;
  }
}

interface Branch {
  opening: string;
  missing: readonly string[];
  idOpening: string | null;
  begins: readonly string[];
  said: readonly OldMessage[];
  byId: string | null;
  byPath: string;
}

type Keys = Pick<Branch, 'byId' | 'byPath'>;
type Mark = Pick<SeenChat, 'key' | 'count' | 'digest'> & { counted?: boolean };
type Slot = Keys & { ids: string[]; marks: Mark[] };

/** A full digest cannot identify a shorter export. Only after the full matches, compare with the
 * surviving messages, never a count alone or just the last checkpoint before the file ends. */
function matchShorter(
  r: Reader,
  group: Branch[],
  slots: Slot[],
  originals: ReadonlyMap<string, readonly OldMessage[]>,
  free: Set<Slot>,
  assigned: Map<Branch, Keys>,
): void {
  const pending = group.filter((b) => !assigned.has(b)).sort((a, b) => b.said.length - a.said.length);
  if (pending.length === 0) return;
  const rows = r.prepare(
    'SELECT position, speaker, text, said_at FROM imported_chats WHERE chat = ? AND position < ?',
  );
  for (const slot of slots) {
    for (const { key, count, digest, counted } of slot.marks) {
      if (counted) continue;
      const original = originals.get(digest);
      const shorter = (b: Branch): boolean => !assigned.has(b) && b.said.length < count;
      const longest = pending.find(shorter);
      if (longest === undefined) continue;
      const gone = goneOf(r, key);
      if (!free.has(slot) && gone.length === 0) continue;
      const kept = new Map(rows.all([key, longest.said.length]).map((row) => [Number(row['position']), row]));
      for (const b of pending) {
        if (!shorter(b)) continue;
        const crosses = gone.some((span) => span.from < b.said.length);
        if (!crosses && !free.has(slot)) continue;
        const agrees = b.said.every((m, n) => {
          // A copy verified against the saved digest can distinguish a different answer
          // even at a blank. Without one the blank must remain ambiguous.
          if (original && isIn(gone, n)) return original[n]?.text === m.text;
          const row = kept.get(n);
          if (row === undefined) return isIn(gone, n);
          if (row['speaker'] !== m.who || (m.at !== null && row['said_at'] !== m.at)) return false;
          return row['text'] === m.text || (row['text'] === '' && isIn(gone, n));
        });
        if (!agrees) continue;
        // Even beside the full copy, a shorter copy crossing an erasure must use the very same
        // key. Neither another ordinal nor its alternative path carries the positional bar.
        assigned.set(b, crosses ? { byId: null, byPath: key } : slot);
        if (!crosses) free.delete(slot);
      }
    }
  }
}

/** A new answer may now stand where a surviving one used to be. Reserve the surviving keys before
 * handing out the remaining positions. Match the longest saved prefix, also when the answer went on. */
function matchKept(
  r: Reader,
  group: Branch[],
  free: Set<Slot>,
  assigned: Map<Branch, Keys>,
  allowExtensions: boolean,
): void {
  const byDigest = new Map<string, Slot[]>();
  const lengths = new Set<number>();
  for (const slot of free) {
    for (const { count, digest, counted } of slot.marks) {
      // A pending list is no proof that an ambiguous continuation was ever kept.
      if (counted && !allowExtensions) continue;
      lengths.add(count);
      const slots = byDigest.get(digest) ?? [];
      slots.push(slot);
      byDigest.set(digest, slots);
    }
  }
  if (lengths.size === 0) return;
  const saved = [...free];
  const originals = new Map<string, readonly OldMessage[]>();
  for (const branch of group) {
    if (assigned.has(branch) || !lengths.has(branch.said.length)) continue;
    const digest = new Reach(branch.said).to(branch.said.length).digest(r);
    const exact = byDigest.get(digest)?.find((slot) => free.has(slot));
    if (exact === undefined) continue;
    originals.set(digest, branch.said);
    assigned.set(branch, exact);
    free.delete(exact);
  }
  if (!allowExtensions) return matchShorter(r, group, saved, originals, free, assigned);
  const extensions = new Map<Branch, Slot[][]>();
  const counts = [...lengths].sort((a, b) => a - b);
  for (const branch of group) {
    if (assigned.has(branch)) continue;
    const read = new Reach(branch.said);
    const choices: Slot[][] = [];
    for (const count of counts) {
      if (count >= branch.said.length) break;
      const digest = read.to(count).digest(r);
      const slots = byDigest.get(digest);
      if (slots === undefined) continue;
      originals.set(digest, branch.said);
      choices.push(slots);
    }
    if (choices.length > 0) extensions.set(branch, choices);
  }
  matchShorter(r, group, saved, originals, free, assigned);
  for (const [branch, choices] of extensions) {
    if (assigned.has(branch)) continue;
    let match: Slot | undefined;
    for (const slots of choices) match = slots.find((slot) => free.has(slot)) ?? match;
    if (match === undefined) continue;
    assigned.set(branch, match);
    free.delete(match);
  }
}

/** A backup may predate every key in a whole-import purge. Only an actual opening mark on
 * that same ledger entry distinguishes a purge with aliases from one with just keys. */
function keyOnly(r: Reader, slots: Slot[], { begins, missing }: Branch): Keys | undefined {
  const keys = new Map(missing.map((k) => [shortOf(k), k]));
  for (const { ids, byId, byPath } of slots) {
    if (ids.length === 0) continue;
    keys.set(shortOf(byPath), byPath);
    if (byId !== null) keys.set(shortOf(byId), byId);
  }
  const row = r
    .prepare(
      `SELECT g.chat FROM imported_chats_gone g WHERE g.chat IN (SELECT value FROM json_each(?))
         AND g.from_position = 0 AND g.to_position IS NULL AND NOT EXISTS (
           SELECT 1 FROM imported_chats_gone a WHERE a.tombstone_id = g.tombstone_id
             AND a.from_position = 0 AND a.to_position IS NULL AND a.chat IN (SELECT value FROM json_each(?)))
       LIMIT 1`,
    )
    .get([JSON.stringify([...keys.keys()]), JSON.stringify(openingNames(r, begins))]);
  const key = keys.get(String(row?.['chat']));
  return key === undefined ? undefined : { byId: null, byPath: key };
}

/** Put a removed branch back in its original slot when a sibling now comes first in the file. */
export function matchBranches(
  r: Reader,
  branches: Branch[],
  counted: readonly SeenChat[],
  next: (branch: Branch, index: number) => Keys,
): void {
  if (!isAnyGone(r)) return;
  const removed = r.prepare(
    `SELECT DISTINCT tombstone_id FROM imported_chats_gone
     WHERE chat IN (SELECT value FROM json_each(?)) AND from_position = 0 AND to_position IS NULL`,
  );
  const purges = (names: string[]): string[] =>
    removed.all([JSON.stringify(names)]).map((row) => String(row['tombstone_id']));
  const seen = new Map(counted.map((c) => [c.key, c]));
  const kept = r.prepare(
    'SELECT key, said_count, said_digest FROM import_items WHERE key IN (?, ?) AND said_digest IS NOT NULL',
  );
  const slotOf = ({ byId, byPath }: Keys): Slot => {
    const keys = byId === null ? [byPath] : [byId, byPath];
    const marks: Mark[] = kept.all([byId, byPath]).map((row) => ({
      key: String(row['key']),
      count: Number(row['said_count']),
      digest: String(row['said_digest']),
    }));
    for (const key of keys) {
      const prior = seen.get(key);
      if (prior !== undefined) marks.push({ ...prior, counted: true });
    }
    return { byId, byPath, ids: purges(keys.map(shortOf)), marks };
  };
  const vacant = (s: Slot): boolean => s.ids.length === 0 && s.marks.length === 0;
  for (const group of Map.groupBy(branches, (b) => b.opening).values()) {
    const first = group[0];
    if (first === undefined) continue;
    const slots = group.map(slotOf);
    // An export can omit even the first answer. Follow occupied ordinals beyond the end of this
    // file so a surviving answer keeps its key, including one counted just before an interrupted tap.
    if (slots.every(vacant) && first.missing.length === 0) continue;
    for (;;) {
      const extra = slotOf(next(first, slots.length));
      if (vacant(extra)) break;
      slots.push(extra);
    }
    const whole = slots.some((s) => s.ids.length > 0);
    if (!first.missing.length && (slots.length < 2 || !whole)) {
      // A single erased message is enough to bind overlapping exports to the same key.
      if (slots.length < 2 || !slots.some((s) => s.marks.some((m) => goneOf(r, m.key).length > 0))) continue;
    }
    // Keep the original slots intact until every removed branch has claimed one. A swap can move
    // a second removed key into a slot we have already visited.
    const free = new Set(slots);
    const assigned = new Map<Branch, Keys>();
    const byPurge = new Map<string, Branch[]>();
    for (const [index, branch] of group.entries()) {
      const ids = purges(namesToAsk(r, branch.begins));
      const own = slots[index];
      if (own !== undefined && own.ids.some((id) => ids.includes(id))) {
        assigned.set(branch, own);
        free.delete(own);
        continue;
      }
      for (const id of ids) {
        const candidates = byPurge.get(id) ?? [];
        candidates.push(branch);
        byPurge.set(id, candidates);
      }
    }
    for (const slot of free) {
      for (const id of slot.ids) {
        const candidates = byPurge.get(id);
        let branch = candidates?.pop();
        while (branch !== undefined && assigned.has(branch)) branch = candidates?.pop();
        if (branch === undefined) continue;
        assigned.set(branch, slot);
        free.delete(slot);
        break;
      }
    }
    // Absence from this file does not vacate a removed or surviving answer's place.
    for (const slot of free) if (slot.ids.length > 0) free.delete(slot);
    // With no opening evidence an unmatched answer could be the removed one at any position.
    // Route it through the actual barred key, never a fresh ordinal or the alternative path key.
    const barred = assigned.size < group.length ? keyOnly(r, slots, first) : undefined;
    matchKept(r, group, free, assigned, barred === undefined);
    for (const slot of free) if (slot.marks.length > 0) free.delete(slot);
    for (const [index, branch] of group.entries()) {
      if (barred !== undefined) break;
      const own = slots[index];
      if (!assigned.has(branch) && own !== undefined && free.delete(own)) assigned.set(branch, own);
    }
    const remaining = free.values();
    let ordinal = slots.length;
    for (const branch of group) {
      const slot = assigned.get(branch) ?? barred ?? remaining.next().value ?? next(first, ordinal++);
      branch.byId = slot.byId;
      branch.byPath = slot.byPath;
    }
  }
}
