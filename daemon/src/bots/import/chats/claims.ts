import { createHash } from 'node:crypto';
import type { Reader } from '../../../engine/rows.ts';
import { namesToAsk } from './begins.ts';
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
  begins: readonly string[];
  said: readonly OldMessage[];
  byId: string | null;
  byPath: string;
}

type Slot = Pick<Branch, 'byId' | 'byPath'> & { ids: string[] };

/** A new answer may now stand where a surviving one used to be. Reserve the surviving keys before
 * handing out the remaining positions. Match the longest saved prefix, also when the answer went on. */
function matchKept(r: Reader, group: Branch[], free: Set<Slot>, assigned: Map<Branch, Slot>): void {
  const marks = r.prepare(
    'SELECT said_count, said_digest FROM import_items WHERE key IN (?, ?) AND said_digest IS NOT NULL',
  );
  const byDigest = new Map<string, Slot[]>();
  const lengths = new Set<number>();
  for (const slot of free) {
    for (const row of marks.all([slot.byId, slot.byPath])) {
      const digest = String(row['said_digest']);
      lengths.add(Number(row['said_count']));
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

/** Put a removed branch back in its original slot when a sibling now comes first in the file. */
export function matchBranches(r: Reader, branches: Branch[]): void {
  if (branches.length < 2 || !isAnyGone(r)) return;
  const removed = r.prepare(
    `SELECT DISTINCT tombstone_id FROM imported_chats_gone
     WHERE chat IN (SELECT value FROM json_each(?)) AND from_position = 0 AND to_position IS NULL`,
  );
  const purges = (names: string[]): string[] =>
    removed.all([JSON.stringify(names)]).map((row) => String(row['tombstone_id']));
  for (const group of Map.groupBy(branches, (b) => b.opening).values()) {
    if (group.length < 2) continue;
    const slots = group.map((b) => {
      const keys = b.byId === null ? [b.byPath] : [b.byId, b.byPath];
      return { byId: b.byId, byPath: b.byPath, ids: purges(keys.map(shortOf)) };
    });
    if (slots.every((s) => s.ids.length === 0)) continue;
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
    matchKept(r, group, free, assigned);
    for (const [index, branch] of group.entries()) {
      const own = slots[index];
      if (!assigned.has(branch) && own !== undefined && free.delete(own)) assigned.set(branch, own);
    }
    const remaining = free.values();
    for (const branch of group) {
      const slot = assigned.get(branch) ?? remaining.next().value;
      if (slot === undefined) continue;
      branch.byId = slot.byId;
      branch.byPath = slot.byPath;
    }
  }
}
