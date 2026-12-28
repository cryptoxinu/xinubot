import { createHash } from 'node:crypto';
import type { Reader } from '../../../engine/rows.ts';
import { namesToAsk } from './begins.ts';
import { isAnyGone, shortOf } from './gone.ts';
import { asRead } from './reach.ts';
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
  byId: string | null;
  byPath: string;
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
    const slots = group.flatMap((b) => {
      const keys = b.byId === null ? [b.byPath] : [b.byId, b.byPath];
      return purges(keys.map(shortOf)).map((id) => ({ id, branch: b }));
    });
    if (slots.length === 0) continue;
    const matches = new Map(group.map((b) => [b, purges(namesToAsk(r, b.begins))]));
    const available = new Set(group);
    for (const { id, branch } of slots) {
      if (!available.delete(branch) || matches.get(branch)?.includes(id)) continue;
      const other = [...available].find((b) => matches.get(b)?.includes(id));
      if (other === undefined) continue;
      [branch.byId, other.byId] = [other.byId, branch.byId];
      [branch.byPath, other.byPath] = [other.byPath, branch.byPath];
      available.delete(other);
    }
  }
}
