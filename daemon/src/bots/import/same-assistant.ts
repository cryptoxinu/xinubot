import type { Reader } from '../../engine/rows.ts';
import { digests } from '../../memory/tombstones.ts';
import type { Tx } from '../../store/index.ts';
import type { OldChat } from './chats/recognise.ts';
import type { Sorted } from './classify.ts';
import type { SourceKind } from './types.ts';

/*
 * An old assistant is exported once more, and the folder or the archive has another name and other bytes. It is known by
 * what stands in it: its conversations, the names of its files and its longer notes. Digests with a key of this
 * installation are kept of these beside the import (`imports.known_by`), and nothing that anybody could read.
 */

export interface KnownBy {
  space: string;
  /** The folder or the archive. */
  root: string;
  /** This assistant, whatever holds it: what the first of its imports had as `root`. */
  assistant: string;
  files: string[];
  /** Of its notes, each with where it stood. */
  texts: string[];
  /** Of its conversations, by their id and the time at which they began. */
  chats: string[];
  /** When the last of its files was written, and when something was said for the last time. */
  at?: number;
  said?: number;
}

/** So many conversations are written down, half of them the newest and half of them the oldest. */
const MOST_CHATS = 4_000;
/** So long is a note at least by which an assistant is known. "Berth 4" stands in many. */
const LONG_ENOUGH = 40;
/** So many files, or notes, have to be the same where no conversation says it. */
const [SAME_FILES, SAME_TEXTS] = [3, 2];

const OF_IT: ReadonlySet<SourceKind> = new Set([
  ...(['identity', 'bot_file', 'instructions', 'core_memory', 'dated_note', 'note', 'conversation'] as const),
]);
const NOTES: ReadonlySet<SourceKind> = new Set(['dated_note', 'note']);
/** What such programs themselves call a folder or a file. */
const COMMON = new RegExp(
  '^(?:bots|profiles|agents|main|default|workspace|memory|memories|notes?|journal|sessions?|conversations?|chats?|' +
    'history|transcripts?|soul|identity|persona|bot|rules|user|profile|people|contacts|personal|work|private|index|' +
    'readme|todo|ideas|inbox|projects?|tasks|log|state|export|messages|data|untitled|new)$',
);
/** Whether somebody has given a name in this path. A day or a number is none. */
const isNamed = (path: string): boolean =>
  path
    .toLowerCase()
    .replace(/\.[a-z]+$/, '')
    .split('/')
    .some((part) => {
      const words = part.split(/[^\p{L}]+/u).filter((w) => w.length > 2);
      return words.some((w) => !COMMON.test(w));
    });

type Mark = (kind: string, ...said: readonly (string | null)[]) => string;
/** A short digest of one of these things, in a space. */
const marker = (r: Reader, space: string): Mark => {
  const keyed = digests(r);
  return (...all) => keyed(JSON.stringify(['old assistant', space, ...all])).slice(0, 16);
};
export const isOfNotes = (f: Sorted): boolean => NOTES.has(f.kind);

export const fileMarks = (r: Reader, space: string, files: readonly Sorted[]): string[] => {
  const mark = marker(r, space);
  return files
    .filter((f) => OF_IT.has(f.kind) && isNamed(f.entry.path))
    .map((f) => mark('file', f.entry.path));
};
/** Null: too short to be known by. */
export function textMark(r: Reader, space: string, path: string, text: string): string | null {
  const said = text.trim();
  return said.length < LONG_ENOUGH ? null : marker(r, space)('note', path, said);
}
/** Those that have an id and a time. Many are called "main" and begin with "Good morning". */
export function chatMarks(r: Reader, space: string, chats: readonly OldChat[]): string[] {
  const mark = marker(r, space);
  return chats.flatMap(({ id, said: [first] }) =>
    id === undefined || first?.on === undefined ? [] : [mark('chat', id, first.on, first.who, first.text)],
  );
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
 * the same they are two. Without any, most of the names of the files have to be the same, or some of the longer notes.
 */
export function areSame(a: KnownBy, b: KnownBy): boolean {
  if (a.root === b.root) return true;
  if (a.chats.length > 0 && b.chats.length > 0) return shared(a.chats, b.chats) > 0;
  const files = shared(a.files, b.files);
  const fewest = Math.min(new Set(a.files).size, new Set(b.files).size);
  return (files >= SAME_FILES && files * 3 >= fewest * 2) || shared(a.texts, b.texts) >= SAME_TEXTS;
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
