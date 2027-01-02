import { createHmac } from 'node:crypto';
import type { Row } from '../store/driver.ts';
import type { Tx } from '../store/index.ts';
import { SAID_DOSE, amountsIn, nameOf, predicateOf, secondOf, shownKey } from './predicates.ts';
import { lineOf } from './rivals.ts';
import type { Key, Reader } from './types.ts';

/** Ids and digests only: a tombstone never holds what it is about. */
export interface Match {
  refs: string[];
  keyDigests: string[];
  valueDigests: string[];
  /** Of what the owner refused of corrections: for each of them the digests of its words, by which a new one is known. */
  about?: string[][];
}

/** Without case and quotation marks, whichever way they are written. */
export const bare = (text: string): string =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[“”„«»"'‘’`]/g, '');
/** A value as it is compared: without case, spaces at the ends or marks around it. */
export const plain = (text: string): string =>
  bare(text)
    .replace(/(?<!\S)(?=[.,]\d)/gu, '0')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.,;:!?]+|[\s.,;:!?]+$/g, '');

/** Whether the same amount was written, with or without a space before the unit. */
const amountText = (s: string): string =>
  plain(s.replace(/(\d)(?=[¼½¾⅐-⅞])/gu, '$1 '))
    .replaceAll('⁄', '/')
    .replace(/(?<!\d)\s|\s(?!\d)/gu, '');
export const sameAmount = (a: string, b: string): boolean => amountText(a) === amountText(b);

/** Whether the words of `part` stand in `text` one after another, and not inside other words. */
export function holds(text: string, part: string): boolean {
  return placesOf(` ${wordsOnly(text)} `, wordsOnly(part)).length > 0;
}
/** The words of a text with one space between two of them. */
export const wordsOnly = (text: string): string => text.replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
/** Where these words begin in a text of words alone, with a space at each end of it. */
export function placesOf(all: string, words: string): number[] {
  const found: number[] = [];
  if (words === '') return found;
  const isUnspaced = UNSPACED.test(words);
  // Such a script has no borders of words, so there the place alone counts.
  const ends = (a: string, b: string): boolean =>
    a === ' ' || (isUnspaced && (UNSPACED.test(a) || UNSPACED.test(b)));
  for (let at = all.indexOf(words); at >= 0; at = all.indexOf(words, at + 1))
    if (ends(all[at - 1] ?? ' ', words[0] ?? '') && ends(all[at + words.length] ?? ' ', words.at(-1) ?? ''))
      found.push(at);
  return found;
}
/** Scripts that are written without spaces between words. */
export const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;

const digestKey = (r: Reader): string =>
  String(r.prepare("SELECT value FROM meta WHERE key = 'digest_key'").get()?.['value']);
export function digests(r: Reader): (text: string) => string {
  const key = digestKey(r);
  return (text) => createHmac('sha256', key).update(plain(text)).digest('hex');
}
/** The same of what is a digest already, which `plain` leaves as it is. For whoever asks it millions of times. */
export function digestsOfDigests(r: Reader): (digest: string) => string {
  const key = digestKey(r);
  return (digest) => createHmac('sha256', key).update(digest).digest('hex');
}
export const keyText = (k: Key): string => [k.scope, k.subject, k.predicate].join('\n');

/** For a condition in the statement of every search: what is named here is not found. */
export const HIDDEN = "SELECT r.value FROM tombstones t, json_each(t.match, '$.refs') r";

/**
 * For a condition: the empty row between a sentence that code kept as it stood and a row that was made of it. It says
 * nothing itself.
 */
export const between = (f: string): string => `(${f}.value = '(none)' AND ${f}.valid_to IS NOT NULL
  AND ${f}.predicate GLOB 'said/*'
  AND EXISTS (SELECT 1 FROM facts made WHERE made.id = ${f}.superseded_by AND made.predicate <> ${f}.predicate))`;

/** In the log: `target` is what the owner said of a thing of which `after`, a row that is not their own word, says more. */
export const SAID_SHORT = 'said_short';
/**
 * For a condition: a row that only keeps the owner's own word behind one that says more. Nothing was replaced by that, so
 * it is told to nobody as something that is over.
 */
export const isShort = (f: string): string =>
  `EXISTS (SELECT 1 FROM memory_audit short WHERE short.op = '${SAID_SHORT}' AND short.target = ${f}.id)`;

/**
 * Purges to resume, oldest first. A backup may still hold what they remove.
 * Both vault operations finish in the transaction that writes their tombstone.
 */
export const openPurges = (r: Reader): string[] =>
  r
    .prepare(
      `SELECT id FROM tombstones t WHERE mode = 'purge' AND kind NOT IN ('vault_item', 'vault_value') AND NOT EXISTS (
         SELECT 1 FROM memory_audit a WHERE a.op = 'purge_done' AND a.target = t.id) ORDER BY created_at, id`,
    )
    .all()
    .map((x) => String(x['id']));

export function putTombstone(
  t: Tx,
  o: {
    id: string;
    kind: string;
    match: Match;
    reason: string;
    mode: 'suppress' | 'purge';
    gitObjects?: string[];
    at: number;
  },
): void {
  t.prepare(
    `INSERT INTO tombstones (id, kind, match, reason, mode, git_objects, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run([
    ...[o.id, o.kind, JSON.stringify(o.match), o.reason, o.mode],
    ...[o.gitObjects === undefined ? null : JSON.stringify(o.gitObjects), o.at],
  ]);
  // A question and its labels may repeat a forgotten row. Withdraw the entire card before another tap can see it.
  if (o.match.refs.length === 0) return;
  const cards = t
    .prepare(
      `SELECT c.id FROM cards c JOIN memory_audit a ON a.target=c.id
    WHERE c.state='open' AND a.op='asked' AND a.after ->> '$.do' IN ('care','amend','over')
      AND EXISTS (SELECT 1 FROM json_tree(a.after) j WHERE j.atom IN (SELECT value FROM json_each(?)))`,
    )
    .all([JSON.stringify(o.match.refs)]);
  for (const card of cards) t.updateCard(String(card['id']), { state: 'superseded' });
}

/**
 * What a tombstone over these ids names: the rows, the messages they come from with the round of talk around each, and
 * the digests by which the same thing is known again. A session that is read later finds none of it. `said`: also every
 * other round and message of the space in which the same was said, as it would come back from there. With a row goes the
 * sentence that it was made of, also where that one still stands for what else it says, and every sentence that says of
 * it that it is over, and every other row that says the same from the same words. `askedIn`: the message in which the owner asked for it, which may say something else too.
 */
export function matchOf(
  r: Reader,
  refs: readonly string[],
  { said = true, askedIn }: { said?: boolean; askedIn?: string | undefined } = {},
): Match {
  const digest = digests(r);
  const named = r
    .prepare(
      `SELECT * FROM facts WHERE id IN (SELECT value FROM json_each($refs)) OR id IN (SELECT f.id FROM facts b
         JOIN facts f ON f.source_msg = b.source_msg AND f.predicate = b.predicate AND f.value <> '(none)'
         WHERE b.superseded_by IN (SELECT value FROM json_each($refs)) AND ${between('b')})`,
    )
    .all({ refs: JSON.stringify(refs) });
  const facts = [...named, ...twinsOf(r, named), ...endsOf(r, named, refs), ...shortOf(r, named, refs)];
  const messages = facts.flatMap((f) => (typeof f['source_msg'] === 'string' ? [f['source_msg']] : []));
  const rounds = r
    .prepare(
      `SELECT DISTINCT c.path FROM messages m JOIN chunks c ON c.kind = 'round' AND c.file_sha = m.run_id
       WHERE m.id IN (SELECT value FROM json_each(?))`,
    )
    .all([JSON.stringify([...refs, ...messages])])
    .map((c) => String(c['path']));
  const again = said
    ? facts.flatMap((f) => saidAgain(r, f['space'], String(f['value']))).filter((id) => id !== askedIn)
    : [];
  const key = (f: Row): string =>
    keyText({
      ...{ scope: String(f['scope']), subject: String(f['subject']), predicate: String(f['predicate']) },
    });
  return {
    refs: [...new Set([...refs, ...facts.map((f) => String(f['id'])), ...messages, ...rounds, ...again])],
    keyDigests: [...new Set(facts.map((f) => digest(key(f))))],
    valueDigests: [...new Set(facts.map((f) => digest(String(f['value']))))],
  };
}

/**
 * Whether a text says a value that the owner has had forgotten in this space, and that nobody has told since. It is asked
 * when the text is read, so an undo brings the text back as it was.
 */
export function saysForgotten(r: Reader, space: string): (text: string) => boolean {
  const values = r
    .prepare(
      `SELECT DISTINCT f.value FROM facts f WHERE f.id IN (${HIDDEN}) AND f.value <> '(none)'
         AND (f.space IS NULL OR f.space = ?) AND NOT EXISTS (SELECT 1 FROM facts n
           WHERE n.value = f.value AND n.valid_to IS NULL AND n.id NOT IN (${HIDDEN}))`,
    )
    .all([space])
    .map((f) => plain(String(f['value'])))
    .filter(isKnownBy);
  return (text) => values.some((v) => holds(plain(text), v));
}

/**
 * The rows that say the same as one of these of the same thing, from the same words of the owner: what held before an end
 * that was taken back, and what holds again since, are two rows. An older copy makes the second one anew, under an id that
 * no line of the ledger names.
 */
export function twinsOf(r: Reader, facts: readonly Row[]): Row[] {
  const own = new Set(facts.map((f) => String(f['id'])));
  const found = facts.flatMap((f) =>
    f['source_msg'] === null || f['source_msg'] === '' || f['value'] === '(none)'
      ? []
      : r
          .prepare('SELECT * FROM facts WHERE source_msg = ? AND value = ? AND subject = ? COLLATE NOCASE')
          .all([String(f['source_msg']), String(f['value']), String(f['subject'])])
          .filter((x) => keyOf(x) === keyOf(f) && !own.has(String(x['id']))),
  );
  return [...new Map(found.map((x) => [String(x['id']), x])).values()];
}
const keyOf = (f: Row): string => shownKey(String(f['predicate'])).toLowerCase();

/**
 * What the owner said of the same things in fewer words, which goes when they want the thing itself gone. With an import or
 * an account only that goes which came from there, and not their own word.
 */
export function shortOf(r: Reader, facts: readonly Row[], refs: readonly string[]): Row[] {
  if (refs.some((ref) => /^(?:imp_|from:)/.test(ref))) return [];
  const ids = JSON.stringify(facts.map((f) => String(f['id'])));
  return r
    .prepare(
      `SELECT * FROM facts f WHERE f.superseded_by IN (SELECT value FROM json_each($ids)) AND ${isShort('f')}
         AND f.id NOT IN (SELECT value FROM json_each($ids))`,
    )
    .all({ ids });
}

/** The sentences in which the owner said that one of these is no longer so, where they name it: they say it as well. */
export function endsOf(r: Reader, facts: readonly Row[], refs: readonly string[]): Row[] {
  const takingBack = refs.some((ref) => ref.startsWith('imp_'));
  const found = facts.flatMap((f) => {
    const [key, value] = [String(f['predicate']), String(f['value'])];
    if (value === '(none)' || isEnd(f)) return [];
    // A medicine is named in the key, beside its dose.
    const thing = predicateOf(key)?.many === true ? secondOf(key).replaceAll('_', ' ') : '';
    const doses = amountsIn(value);
    const names = [value, nameOf(value), thing, ...doses].map(plain).filter((x) => x !== '');
    return r
      .prepare(
        `SELECT * FROM facts WHERE id IN (SELECT value FROM json_each(?)) AND predicate GLOB 'status/said_*'`,
      )
      .all([JSON.stringify(lineOf(r, String(f['id'])))])
      .filter((x) => {
        // A disputed sentence belongs to its speaker even when it repeats the amount from the import.
        if (takingBack && x['origin'] === 'owner' && String(x['source_msg']).startsWith('msg_')) return false;
        const words = plain(String(x['value']));
        // The medicine's name alone does not repeat its old dose.
        if (doses.length > 0 && String(x['predicate']).endsWith(SAID_DOSE))
          return amountsIn(words).some((amount) => doses.some((d) => sameAmount(d, amount)));
        return names.some((name) => holds(words, name));
      });
  });
  const own = new Set(facts.map((f) => String(f['id'])));
  return [...new Map(found.map((x) => [String(x['id']), x])).values()].filter(
    (x) => !own.has(String(x['id'])),
  );
}
const isEnd = (f: Row): boolean => String(f['predicate']).startsWith('status/said_');

const LEAST = 4;
/** Long enough that the same words are the same thing. */
const isKnownBy = (words: string): boolean => words.length >= (UNSPACED.test(words) ? 2 : LEAST);
/**
 * Where in a space the words of a value stand: the rounds, by the message that each begins with, and the messages. A chat
 * that has read something from outside has no rounds, and a round holds a long message only in part.
 */
function saidAgain(r: Reader, space: Row[string] | undefined, value: string): string[] {
  const words = plain(value);
  const unspaced = UNSPACED.test(words);
  if (!isKnownBy(words)) return [];
  const phrase = (words.match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
  if (phrase === '') return [];
  // The index knows no words of a script without spaces, so there the text itself is looked at.
  const [inRound, inMessage] = unspaced
    ? ['instr(c.text, $value) > 0', 'instr(messages_fts.text, $value) > 0']
    : [
        'c.n IN (SELECT rowid >> 1 FROM recall_fts WHERE recall_fts MATCH $phrase AND rowid & 1 = 1)',
        'messages_fts MATCH $phrase',
      ];
  return r
    .prepare(
      `SELECT c.path AS id, c.text FROM chunks c
         WHERE c.kind = 'round' AND ($space IS NULL OR c.space = $space) AND ${inRound}
       UNION ALL
       SELECT m.id, messages_fts.text FROM messages_fts JOIN messages m ON m.n = messages_fts.rowid
         JOIN threads h ON h.id = m.thread_id
         WHERE m.role IN ('owner', 'bot') AND ($space IS NULL OR h.space = $space) AND ${inMessage}`,
    )
    .all({ space: space ?? null, ...(unspaced ? { value: value.trim() } : { phrase: `text : "${phrase}"` }) })
    .filter((x) => holds(plain(String(x['text'])), words))
    .map((x) => String(x['id']));
}

/**
 * Whether the owner has had this forgotten. Only a new statement of the owner brings it back: `saidAt` is when the
 * owner said it, and what they had forgotten after that stays forgotten.
 */
export function isTombstoned(r: Reader, f: Key & { value: string }, saidAt = 0): boolean {
  const digest = digests(r);
  return (
    r
      .prepare(
        `SELECT 1 AS n FROM tombstones t WHERE EXISTS (SELECT 1 FROM json_each(t.match, '$.keyDigests') WHERE value = ?)
           AND EXISTS (SELECT 1 FROM json_each(t.match, '$.valueDigests') WHERE value = ?) AND t.created_at >= ? LIMIT 1`,
      )
      .get([digest(keyText(f)), digest(f.value), saidAt]) !== undefined
  );
}
