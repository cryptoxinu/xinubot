import type { Json } from '@xinu/proto';
import { isTrash, partsOfPlace } from '../../policy/trash.ts';

/** "createDraftMessage", "gmail.send-mail" and "Jetzt buchen" as words, in small letters and without accents. */
export const wordsOf = (text: string): string[] =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replaceAll(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== '');

const set = (words: string): ReadonlySet<string> => new Set(words.trim().split(/\s+/));
/** What only looks, and what puts one more thing somewhere: nothing of the owner goes by them, wherever that is. */
const LEAVES =
  set(`get list read search find fetch view show describe count query look check lookup browse open
  download export create copy duplicate upload append import`);
/** What takes a thing from where it is. Where it cannot be known where to, it may be a Trash. */
const MOVES = set('move relocate refile migrate verschieben deplacer mover spostare');
/** What puts one content in the place of another. */
const WRITES = set('write update set edit modify change replace overwrite patch save put');

const GONE = set('delete deleted trash trashed purge purged erase erased destroy destroyed');
const BESIDE_GONE = set('is be as mark marked permanently permanent at to move moved in the');
const DELETES = set('delete purge erase destroy wipe trash');
const EMPTIES = set('clear empty');
/** Where a thing goes, or what it stands under from then on. */
const TO =
  set(`to into destination dest target new add added parent parents folder folders mailbox mailboxes label labels
  directory dir container section list column lane board collection space status state visibility`);
/** Beside those, these say that it is another place than that, or no place at all: "newText". */
const NOT_TO =
  set(`from source src old remove removed exclude current previous original name title text content value
  body`);
/** Beside others in one place. A number there says nothing of a Trash. */
const ORDER = set('position index row order rank before after offset');
const CONTENT = set('content contents text body value values data markdown html');

/** Whether the name says that a thing goes from one place to another. */
export const isMove = (names: readonly string[]): boolean => names.some((w) => MOVES.has(w));

/** An id, which says nothing of what it is the id of: letters behind figures, in one long word. "Invoices-2026" is a name. */
const isId = (s: string): boolean =>
  /^(?:\d+|label_\d+)$/i.test(s) ||
  (/^[\w-]+$/.test(s) &&
    /\d[a-z]/i.test(s) &&
    (s.length >= 12 || (s.length >= 8 && /[a-z]/.test(s) && /[A-Z]/.test(s))));
/** Undefined: it says that there is a place, and not which. */
function intoTrash(place: string): boolean | undefined {
  if (isTrash(place)) return true;
  const isLink = /^[a-z][\w+.-]*:\/\//i.test(place.trim());
  const parts = partsOfPlace(place);
  if (place.includes('$')) return undefined;
  return (isLink ? parts.some(isId) : parts.length === 1 && isId(parts[0] ?? '')) ? undefined : false;
}

/** More than this is not looked at, and then nobody can say what is in it. */
const MOST_NODES = 5_000;
const isOn = (v: Json | undefined): boolean =>
  v !== undefined && v !== null && !['', 0, false, 'false'].some((off) => v === off);

interface Seen {
  /** What it does in so many words, or where it puts a thing. */
  gone: boolean;
  /** Whether that is so cannot be said. */
  isOpen: boolean;
  /** A place is named for whatever it moves. */
  hasPlace: boolean;
}
/** What the arguments of a call say of where things go, however deep it stands in them. */
function lookedAt(args: Json, does: { moves: boolean; writes: boolean }): Seen {
  const seen: Seen = { gone: false, isOpen: false, hasPlace: false };
  let nodes = 0;
  /** A name, a list of them, or the thing itself with its name or its id. */
  const placed = (v: Json, isMoved: boolean): void => {
    if (typeof v === 'string' || typeof v === 'number') {
      if (v === '') return;
      seen.hasPlace = true;
      const is = intoTrash(String(v));
      if (is === true) seen.gone = true;
      if (is === undefined && isMoved) seen.isOpen = true;
    } else if (Array.isArray(v)) for (const x of v) placed(x, isMoved);
    else if (typeof v === 'object' && v !== null)
      for (const k of ['name', 'path', 'title', 'id', 'type']) if (isOn(v[k])) placed(v[k] ?? null, isMoved);
  };
  const walk = (v: Json, depth: number): void => {
    if (++nodes > MOST_NODES || depth > 12) {
      seen.isOpen = true;
      return;
    }
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (typeof v !== 'object' || v === null) return;
    for (const [key, x] of Object.entries(v)) {
      const words = wordsOf(key);
      const [first = ''] = words;
      // "trashed": true, "deletedAt": a day, "deleteDimension": what of it.
      const isState = words.some((w) => GONE.has(w)) && words.every((w) => GONE.has(w) || BESIDE_GONE.has(w));
      if (isOn(x) && (isState || DELETES.has(first))) seen.gone = true;
      if (isOn(x) && EMPTIES.has(first)) seen.isOpen = true;
      if (words.some((w) => ORDER.has(w)) && x !== null) seen.hasPlace = true;
      else if (words.some((w) => TO.has(w)) && !words.some((w) => NOT_TO.has(w)))
        // To give a thing another folder is to move it, whatever the tool is called.
        placed(x, does.moves || (words.includes('add') && words.some((w) => w.startsWith('parent'))));
      // One of several operations, each with its own name: {type: "delete_row"}.
      if (['type', 'op', 'operation', 'action', 'method', 'kind'].includes(key) && typeof x === 'string')
        if (DELETES.has(wordsOf(x)[0] ?? '')) seen.gone = true;
      if (does.writes && words.length === 1 && CONTENT.has(first) && isEmpty(x)) seen.isOpen = true;
      walk(x, depth + 1);
    }
  };
  walk(args, 0);
  return seen;
}
const isEmpty = (v: Json): boolean =>
  v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

/**
 * Whether a call to a tool of a server deletes something, by what it is given: into a Trash, out of a table, marked as
 * deleted. `names`: the words of the tool and of what it is told to do. Undefined: it takes a thing away to a place that
 * nobody can name, or leaves nothing where something may stand.
 */
export function goneBy(names: readonly string[], args: Json): boolean | undefined {
  const first = names.find((w) => LEAVES.has(w) || MOVES.has(w) || WRITES.has(w) || DELETES.has(w));
  const moves = isMove(names);
  if (first !== undefined && LEAVES.has(first) && !moves) return false;
  const seen = lookedAt(args, { moves, writes: names.some((w) => WRITES.has(w)) });
  if (seen.gone) return true;
  return seen.isOpen || (moves && !seen.hasPlace) ? undefined : false;
}
