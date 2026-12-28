import type { Reader } from '../../engine/rows.ts';
import { digests } from '../../memory/tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { OldChat } from './chats/recognise.ts';
import type { Sorted } from './classify.ts';
import type { SourceKind } from './types.ts';

/*
 * An old assistant is exported once more, and the folder or the archive has another name and other bytes. It is known by
 * what stands in it: its conversations and its longer notes. Digests with a key of this
 * installation are kept of these beside the import (`imports.known_by`), and nothing that anybody could read.
 */

export interface KnownBy {
  space: string;
  /** The folder or the archive. */
  root: string;
  /** This assistant, whatever holds it: what the first of its imports had as `root`. */
  assistant: string;
  /** Of its notes, each with where it stood. */
  texts: string[];
  /** Of its conversations, by id and opening. Untimed ones can only confirm the same folder. */
  chats: string[];
  /** When the last of its files was written, and when something was said for the last time. */
  at?: number;
  said?: number;
}

/** So many conversations are written down, half of them the newest and half of them the oldest. */
const MOST_CHATS = 4_000;
/** So long is a note at least by which an assistant is known. "Berth 4" stands in many. */
const LONG_ENOUGH = 40;
/** How many notes have to match when the conversations tell us nothing. */
const SAME_TEXTS = 2;
const NOTES: ReadonlySet<SourceKind> = new Set(['dated_note', 'note']);

type Mark = (kind: string, ...said: readonly (string | null)[]) => string;
/** A short digest of one of these things, in a space. */
const marker = (r: Reader, space: string): Mark => {
  const keyed = digests(r);
  return (...all) => keyed(JSON.stringify(['old assistant', space, ...all])).slice(0, 16);
};
export const isOfNotes = (f: Sorted): boolean => NOTES.has(f.kind);

/** Null: too short to be known by. */
export function textMark(r: Reader, space: string, path: string, text: string): string | null {
  const said = text.trim();
  return said.length < LONG_ENOUGH ? null : marker(r, space)('note', path, said);
}
/** An untimed session can contradict a reused folder. A common greeting alone cannot identify an assistant. */
const UNTIMED = 'untimed:';
export function chatMarks(r: Reader, space: string, chats: readonly OldChat[]): string[] {
  const mark = marker(r, space);
  return chats.flatMap(({ id, said: [first, next] }) => {
    if (id === undefined || first === undefined) return [];
    if (first.on !== undefined) return [mark('chat', id, first.on, first.who, first.text)];
    return [UNTIMED + mark('session', id, first.who, first.text, next?.who ?? null, next?.text ?? null)];
  });
}
/** `all`: the newest first. */
export const someOf = (all: readonly string[]): string[] =>
  all.length <= MOST_CHATS ? [...all] : [...all.slice(0, MOST_CHATS / 2), ...all.slice(-MOST_CHATS / 2)];

const shared = (a: readonly string[], b: readonly string[]): number => {
  const there = new Set(b);
  return new Set(a.filter((x) => there.has(x))).size;
};
/**
 * Whether both are exports of one assistant. One conversation that both have says it, and when both have some and none is
 * the same they are two. Without any, look for the same longer notes in the same places. File names alone are not enough.
 */
export function areSame(a: KnownBy, b: KnownBy): boolean {
  if (a.chats.length > 0 && b.chats.length > 0) {
    const timed = (c: string): boolean => !c.startsWith(UNTIMED);
    const first = a.chats.filter(timed);
    const second = b.chats.filter(timed);
    if (first.length > 0 && second.length > 0) return shared(first, second) > 0;
    if (shared(a.chats, b.chats) === 0) return false;
  }
  return a.root === b.root || shared(a.texts, b.texts) >= SAME_TEXTS;
}
/**
 * Whether this one is from before the other. What was said last tells it best, as a copy of a file can be younger than what
 * stands in it. Where nothing tells it, the one that the owner has handed over later is the later one.
 */
export function isOlder(a: KnownBy, b: KnownBy | null): boolean {
  if (b === null) return false;
  if (a.said !== undefined && b.said !== undefined && a.said !== b.said) return a.said < b.said;
  return a.at !== undefined && b.at !== undefined && a.at < b.at;
}

/** What is known of the assistant of an import. */
export function knownBy(r: Reader, importId: string): KnownBy | null {
  const known = r.prepare('SELECT known_by FROM imports WHERE id = ?').get([importId])?.['known_by'];
  return typeof known === 'string' ? (JSON.parse(known) as KnownBy) : null;
}
/** The same of all earlier imports into this space, the last one first. */
export const earlierIn = (r: Reader, space: string, importId: string): KnownBy[] =>
  r
    .prepare(
      `SELECT known_by FROM imports WHERE known_by ->> '$.space' = ? AND id <> ? ORDER BY created_at DESC, id DESC`,
    )
    .all([space, importId])
    .map((x) => JSON.parse(String(x['known_by'])) as KnownBy);
/** Of one that was purged meanwhile nothing is written down. */
export const putKnownBy = (t: Tx, importId: string, known: KnownBy): void =>
  void t
    .prepare("UPDATE imports SET known_by = ? WHERE id = ? AND state = 'reading'")
    .run([JSON.stringify(known), importId]);
