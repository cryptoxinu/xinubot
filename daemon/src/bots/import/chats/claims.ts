import { createHash } from 'node:crypto';
import type { Reader } from '../../../engine/rows.ts';
import { earlierOf, namesToAsk, openingNames } from './begins.ts';
import type { SeenChat } from './counted.ts';
import { type Span, goneOf, isAnyGone, shortOf } from './gone.ts';
import { Prefixes } from './prefixes.ts';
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

export interface Branch {
  omit?: boolean;
  opening: string;
  missing: readonly string[];
  idOpening: string | null;
  begins: readonly string[];
  said: readonly OldMessage[];
  byId: string | null;
  byPath: string;
}

type Keys = Pick<Branch, 'byId' | 'byPath'>;
type Prefix = Pick<SeenChat, 'count' | 'digest'>;
type Mark = Prefix & { key: string; counted?: boolean; earlier?: Prefix };
type Slot = Keys & { ids: string[]; marks: Mark[]; positions: Map<string, Span[]> };
const only = (key: string): Keys => ({ byId: null, byPath: key });

/** Only the store needs this fourth field on the first step. The first three
 * fields (opening, lookup aliases and label) keep their meanings in begins.ts.
 * One prefix suffices: every later append has to agree with that same prefix. */
export function withPrefix(begins: readonly string[], prefix?: Prefix): readonly string[] {
  if (!prefix) return begins;
  const [first, ...rest] = begins;
  if (!first) return begins;
  return [first + ':' + prefix.count + '.' + prefix.digest, ...rest];
}

function oneChain(branches: Branch[]): boolean {
  let longest: readonly OldMessage[] = [];
  for (const { said } of branches) if (said.length > longest.length) longest = said;
  return branches.every(({ said }) =>
    said.every((m, n) => {
      const other = longest[n];
      return m.who === other?.who && m.on === other.on && m.text === other.text;
    }),
  );
}

/** Exact answers have first claim. A positional deletion, unlike an ordinary ordinal, is
 * not consumed by that claim. Every copy with that digest must observe the same positions. */
function matchKept(
  r: Reader,
  group: Branch[],
  free: Set<Slot>,
  assigned: Map<Branch, Keys>,
  protectedPrefixes: Map<string, Prefix>,
  barred: boolean,
): void {
  const saved = [...free];
  const unknown = new Set<string>();
  let unknownThrough = 0;
  for (const slot of saved) {
    for (const [key, spans] of slot.positions) {
      // A restored digest can predate the deletion. It identifies only the
      // messages it covers, so a later blank still needs its original key.
      let through = 0;
      for (const span of spans) through = Math.max(through, (span.to ?? Infinity) + 1);
      if (slot.marks.some((m) => !m.counted && m.key === key && m.count >= through)) continue;
      unknown.add(key);
      unknownThrough = Math.max(unknownThrough, through);
    }
  }

  type Choice = { slot: Slot; key: string; count: number };
  const byDigest = new Map<string, Choice[]>();
  const protectedBy = new Map<string, Choice>();
  const verified = new Map<string, Choice[]>();
  const reserved = new Set<string>();
  let restored: Mark | undefined;
  const lengths = new Set<number>();
  for (const slot of saved) {
    for (const mark of slot.marks) {
      const { key, count, digest, counted } = mark;
      // The waiting list is no proof that a suspect branch survived an older purge.
      if (counted && (barred || unknown.size)) continue;
      lengths.add(count);
      const choices = byDigest.get(digest) ?? [];
      const choice = { slot, key, count };
      choices.push(choice);
      byDigest.set(digest, choices);
      if (!counted) {
        const kept = verified.get(digest) ?? [];
        kept.push(choice);
        verified.set(digest, kept);
        // Pin every copy of a sibling covering the orphaned blanks. Keep the prefix
        // that proved the match even after an append replaces the current digest.
        if (unknown.size && count >= unknownThrough) {
          if (!protectedBy.has(digest)) protectedBy.set(digest, choice);
          protectedPrefixes.set(key, mark.earlier ?? mark);
        }
        if (slot.positions.has(key)) protectedBy.set(digest, choice);
        // Only the sole unresolved key can continue from its own saved ending.
        // Record competing endings before exact copies consume any choices.
        if (unknown.size === 1 && unknown.has(key)) {
          restored = mark;
          protectedPrefixes.set(key, mark.earlier ?? mark);
          continue;
        }
        if (count < unknownThrough) reserved.add(digest);
        if (mark.earlier && (unknown.size || slot.positions.has(key))) {
          lengths.add(mark.earlier.count);
          reserved.add(mark.earlier.digest);
        }
      }
    }
  }

  const originals = new Map<string, readonly OldMessage[]>();
  const extensions = new Map<Branch, string[]>();
  const overlaps = new Map<Branch, number>();
  const continuations = new Set<Branch>();
  const counts = [...lengths].sort((a, b) => a - b);
  const claim = (branch: Branch, digest: string, minimum = 0): boolean => {
    const protectedChoice = protectedBy.get(digest);
    const required = Math.max(minimum, overlaps.get(branch) ?? 0);
    const choices = (required ? verified : byDigest).get(digest);
    if (!choices) return false;
    while (choices.length && !free.has(choices.at(-1)!.slot)) choices.pop();
    if ((protectedChoice?.count ?? choices.at(-1)?.count ?? 0) < required) return false;
    const match = protectedChoice ?? choices.pop();
    if (!match) return false;
    assigned.set(branch, protectedChoice ? only(match.key) : match.slot);
    free.delete(match.slot);
    return true;
  };
  for (const branch of group) {
    if (assigned.has(branch)) continue;
    const { said } = branch;
    const read = new Reach(said);
    const choices: string[] = [];
    for (const count of counts) {
      if (count > said.length) break;
      const digest = read.to(count).digest(r);
      if (reserved.has(digest)) overlaps.set(branch, count);
      if (digest === restored?.digest) continuations.add(branch);
      if (!byDigest.has(digest)) continue;
      originals.set(digest, said);
      if (count === said.length) claim(branch, digest);
      else if (!barred && count >= unknownThrough) choices.push(digest);
    }
    if (choices.length && !assigned.has(branch)) extensions.set(branch, choices);
  }

  // A verified continuation that covers the erased position is better evidence
  // than a wildcard there. A match ending before the blank proves nothing about it.
  const wildcard = new Map<Branch, Choice>();
  const pending = group.filter((b) => !assigned.has(b));
  if (!pending.length) return;
  const prefixes = new Prefixes(pending, saved.length);
  for (const slot of saved) {
    for (const { key, count, digest, counted } of slot.marks) {
      if (counted) continue;
      const gone = slot.positions.get(key) ?? [];
      // Even a full match cannot consume the proof for shorter copies. Only
      // prefixes reaching through every orphaned blank can share this sibling.
      const canShare = unknown.size > 0 && count > unknownThrough;
      if (!free.has(slot) && !gone.length && !canShare) continue;
      const original = originals.get(digest);
      const complete = prefixes.match(r, key, count, gone, original, (b, lastBlank) => {
        const crosses = lastBlank !== undefined;
        const shared = crosses || (canShare && b.said.length >= unknownThrough);
        if (assigned.has(b) || (!shared && !free.has(slot))) return;
        if (crosses && !original && extensions.has(b)) {
          if ((wildcard.get(b)?.count ?? 0) <= lastBlank)
            wildcard.set(b, { slot, key, count: lastBlank + 1 });
          return;
        }
        assigned.set(b, shared ? only(key) : slot);
        free.delete(slot);
      });
      if (!complete) {
        for (const b of pending) if (!assigned.has(b)) b.omit = true;
        return;
      }
    }
  }
  if (barred) return;
  const pinned = new Map<string, Branch[]>();
  for (const [branch, choices] of extensions) {
    if (assigned.has(branch)) continue;
    for (const digest of choices.reverse()) {
      if (!claim(branch, digest, wildcard.get(branch)?.count)) continue;
      const match = protectedBy.get(digest);
      if (match) {
        const copies = pinned.get(match.key) ?? [];
        copies.push(branch);
        pinned.set(match.key, copies);
      }
      break;
    }
  }
  for (const copies of pinned.values()) {
    if (!oneChain(copies)) for (const b of copies) b.omit = true;
  }
  for (const [b, { key, slot }] of wildcard) {
    if (assigned.has(b)) continue;
    assigned.set(b, only(key));
    free.delete(slot);
  }
  // A different ending after a protected prefix cannot start a new ordinal.
  for (const b of overlaps.keys()) if (!assigned.has(b)) b.omit = true;

  // A restore may leave only a position, without even one surviving message.
  // One chain of overlapping copies can share that key. Divergent chains or
  // several orphaned keys give no way to tell which one to write.
  if (!unknown.size) return;
  // A branch that disagrees with the restored answer cannot compete for its key.
  const remaining: Branch[] = [];
  for (const b of pending) {
    if (assigned.has(b)) continue;
    if (restored && !continuations.has(b)) b.omit = true;
    else remaining.push(b);
  }
  const [key] = unknown;
  if (key === undefined || unknown.size > 1 || !oneChain(remaining)) {
    for (const b of remaining) b.omit = true;
    return;
  }
  for (const b of remaining) {
    // A spare short copy cannot establish a new ending before the deletion.
    if (b.said.length < unknownThrough) b.omit = true;
    else assigned.set(b, only(key));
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
): Map<string, Prefix> {
  const protectedPrefixes = new Map<string, Prefix>();
  if (!isAnyGone(r)) return protectedPrefixes;
  const removed = r.prepare(
    `SELECT DISTINCT tombstone_id FROM imported_chats_gone
     WHERE chat IN (SELECT value FROM json_each(?)) AND from_position = 0 AND to_position IS NULL`,
  );
  const purges = (names: string[]): string[] =>
    removed.all([JSON.stringify(names)]).map((row) => String(row['tombstone_id']));
  const seen = new Map(counted.map((c) => [c.key, c]));
  const kept = r.prepare(
    `SELECT key, said_count, said_digest, json_extract(said_begins, '$[0]') AS first
     FROM import_items WHERE key IN (?, ?) AND said_digest IS NOT NULL`,
  );
  const slotOf = ({ byId, byPath }: Keys): Slot => {
    const keys = byId === null ? [byPath] : [byId, byPath];
    const marks: Mark[] = kept.all([byId, byPath]).map((row) => {
      const earlier = earlierOf(row['first']);
      return {
        key: String(row['key']),
        count: Number(row['said_count']),
        digest: String(row['said_digest']),
        ...(earlier ? { earlier } : {}),
      };
    });
    for (const key of keys) {
      const prior = seen.get(key);
      if (prior !== undefined) marks.push({ ...prior, counted: true });
    }
    const positions = new Map<string, Span[]>();
    for (const key of keys) {
      const gone = goneOf(r, key).filter((span) => span.from !== 0 || span.to !== null);
      if (gone.length) positions.set(key, gone);
    }
    for (const mark of marks) {
      const first = positions.get(mark.key)?.[0];
      if (!mark.counted && first && first.from < mark.count)
        protectedPrefixes.set(mark.key, mark.earlier ?? mark);
    }
    return { byId, byPath, ids: purges(keys.map(shortOf)), marks, positions };
  };
  const vacant = (s: Slot): boolean => s.ids.length === 0 && s.marks.length === 0 && !s.positions.size;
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
    // Recovered ordinals need not be contiguous. Include their actual keys without
    // materialising every empty slot between them or assigning an alternate path.
    let ordinal = slots.length;
    const present = new Set(slots.flatMap((s) => [s.byId, s.byPath]));
    for (const key of first.missing) if (!present.has(key)) slots.push(slotOf(only(key)));
    if (!slots.some((s) => s.positions.size || s.ids.length)) continue;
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
    matchKept(r, group, free, assigned, protectedPrefixes, barred !== undefined);
    for (const slot of free) if (!vacant(slot)) free.delete(slot);
    for (const [index, branch] of group.entries()) {
      if (barred !== undefined) break;
      const own = slots[index];
      if (!assigned.has(branch) && own !== undefined && free.delete(own)) assigned.set(branch, own);
    }
    const remaining = free.values();
    const unused = (): Keys => {
      for (;;) {
        const candidate = slotOf(next(first, ordinal++));
        if (vacant(candidate)) return candidate;
      }
    };
    for (const branch of group) {
      const slot = assigned.get(branch) ?? barred ?? remaining.next().value ?? unused();
      branch.byId = slot.byId;
      branch.byPath = slot.byPath;
    }
  }
  return protectedPrefixes;
}
