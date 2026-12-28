import { createHash } from 'node:crypto';
import type { Reader } from '../../../engine/rows.ts';
import { namesToAsk } from './begins.ts';
import type { SeenChat } from './counted.ts';
import { isAnyGone, shortOf } from './gone.ts';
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
  idOpening: string | null;
  begins: readonly string[];
  said: readonly OldMessage[];
  byId: string | null;
  byPath: string;
}

type Keys = Pick<Branch, 'byId' | 'byPath'>;
type Slot = Keys & { ids: string[]; marks: Pick<SeenChat, 'key' | 'count' | 'digest'>[] };

/** A full digest cannot identify a shorter export. Only after the full matches, compare with the
 * surviving messages, never a count alone or just the last checkpoint before the file ends. */
function matchShorter(r: Reader, group: Branch[], free: Set<Slot>, assigned: Map<Branch, Slot>): void {
  const pending = group.filter((b) => !assigned.has(b)).sort((a, b) => b.said.length - a.said.length);
  if (pending.length === 0) return;
  const rows = r.prepare(
    'SELECT position, speaker, text, said_at FROM imported_chats WHERE chat = ? AND position < ? ORDER BY position',
  );
  for (const slot of free) {
    for (const { key, count } of slot.marks) {
      const shorter = (b: Branch): boolean => !assigned.has(b) && b.said.length < count;
      const longest = pending.find(shorter);
      if (longest === undefined) continue;
      const kept = rows.all([key, longest.said.length]);
      const match = pending.find((b) => {
        if (!shorter(b)) return false;
        return b.said.every((m, n) => {
          const row = kept[n];
          return (
            row?.['position'] === n &&
            row['speaker'] === m.who &&
            row['text'] === m.text &&
            (m.at === null || row['said_at'] === m.at)
          );
        });
      });
      if (match === undefined) continue;
      assigned.set(match, slot);
      free.delete(slot);
      break;
    }
  }
}

/** A new answer may now stand where a surviving one used to be. Reserve the surviving keys before
 * handing out the remaining positions. Match the longest saved prefix, also when the answer went on. */
function matchKept(r: Reader, group: Branch[], free: Set<Slot>, assigned: Map<Branch, Slot>): void {
  const byDigest = new Map<string, Slot[]>();
  const lengths = new Set<number>();
  for (const slot of free) {
    for (const { count, digest } of slot.marks) {
      lengths.add(count);
      const slots = byDigest.get(digest) ?? [];
      slots.push(slot);
      byDigest.set(digest, slots);
    }
  }
  if (lengths.size === 0) return;
  const counts = [...lengths].sort((a, b) => a - b);
  for (const branch of group) {
    if (assigned.has(branch)) continue;
    const read = new Reach(branch.said);
    let match: Slot | undefined;
    for (const count of counts) {
      if (count > branch.said.length) break;
      const slots = byDigest.get(read.to(count).digest(r));
      if (slots === undefined) continue;
      match = slots.find((slot) => free.has(slot)) ?? match;
    }
    if (match === undefined) continue;
    assigned.set(branch, match);
    free.delete(match);
  }
}

/** Before 0176 a purge kept only keys. A purge of an entire import can have many of those, but no
 * opening aliases. The keys themselves outlive the messages in import_items. */
function keyOnly(r: Reader, slots: Slot[]): Keys | undefined {
  const keys = new Map<string, string>();
  for (const { ids, byId, byPath } of slots) {
    if (ids.length === 0) continue;
    keys.set(shortOf(byPath), byPath);
    if (byId !== null) keys.set(shortOf(byId), byId);
  }
  const row = r
    .prepare(
      `SELECT g.chat FROM imported_chats_gone g WHERE g.chat IN (SELECT value FROM json_each(?))
         AND g.from_position = 0 AND g.to_position IS NULL AND NOT EXISTS (
           SELECT 1 FROM imported_chats_gone a WHERE a.tombstone_id = g.tombstone_id AND a.chat <> g.chat
             AND a.from_position = 0 AND a.to_position IS NULL AND NOT EXISTS (
               SELECT 1 FROM import_items WHERE key >= a.chat AND key < a.chat || 'g'))
       LIMIT 1`,
    )
    .get([JSON.stringify([...keys.keys()])]);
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
    const marks = kept.all([byId, byPath]).map((row) => ({
      key: String(row['key']),
      count: Number(row['said_count']),
      digest: String(row['said_digest']),
    }));
    for (const key of keys) {
      const prior = seen.get(key);
      if (prior !== undefined) marks.push(prior);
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
    if (slots.every(vacant)) continue;
    for (;;) {
      const extra = slotOf(next(first, slots.length));
      if (vacant(extra)) break;
      slots.push(extra);
    }
    if (slots.length < 2 || slots.every((s) => s.ids.length === 0)) continue;
    // Keep the original slots intact until every removed branch has claimed one. A swap can move
    // a second removed key into a slot we have already visited.
    const free = new Set(slots);
    const assigned = new Map<Branch, Slot>();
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
    matchKept(r, group, free, assigned);
    matchShorter(r, group, free, assigned);
    // With no opening evidence an unmatched answer could be the removed one at any position.
    // Route it through the actual barred key, never a fresh ordinal or the alternative path key.
    const barred = assigned.size < group.length ? keyOnly(r, slots) : undefined;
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
