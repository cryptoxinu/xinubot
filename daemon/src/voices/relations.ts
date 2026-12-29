import type { Json, MessageBlock } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { ownerZone } from '../engine/zone.ts';
import { dayIn } from '../memory/dates.ts';
import { isSettled } from '../memory/now.ts';
import { ownWords } from '../memory/pass/own-words.ts';
import { entriesIn, knownIn } from '../memory/people-handles.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { isRentalDesk } from '../trackers/rental.ts';
import { namesHandle, sameHandle } from './addresses.ts';
import { SMALL_WORDS, plain, wordsOf } from './normalise.ts';
import { TITLE } from './prompt.ts';
import type { Audiences, KnownBy } from './types.ts';

/** Everybody can have an address there, so it says nothing of who somebody is. */
const PUBLIC =
  /@(?:g(?:oogle)?mail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton(?:mail)?|pm|gmx|web|aol|fastmail|hey|zoho|mail)\.[a-z.]+$/i;

export interface Whom {
  handle: string;
  name?: string;
  /** Others whom the owner knows have the first name too, so that only the whole name is about this one. */
  isShared?: boolean;
}
export interface Known {
  audience: string;
  by: KnownBy;
}

/** A message of the owner themself, on a device of theirs that is in their hand. */
const BY_HAND = "m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli' AND d.is_owners = 1";
type Message = readonly MessageBlock[];
const blocksOf = (rows: readonly Record<string, unknown>[]): Message[] =>
  rows.map((row) => JSON.parse(String(row['blocks'])) as MessageBlock[]);
/**
 * The words of the owner themself in what a run was asked, on a device of theirs that is in their hand. `after`: only
 * those since then. `talk`: in the whole talk that it belongs to. What they pasted, quoted or forwarded is somebody else's.
 */
export const ownerWords = (r: Reader, runId: string, after = -1, scope: 'talk' | 'run' = 'run'): string =>
  blocksOf(
    r
      .prepare(
        `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
           JOIN runs root ON root.id = (SELECT coalesce(root_id, id) FROM runs WHERE id = ?1)
         WHERE ${BY_HAND} AND m.created_at > ?2 AND m.thread_id = root.thread_id AND (?3 = 'talk' OR m.run_id = root.id)
         ORDER BY m.rowid`,
      )
      .all([runId, after, scope]),
  )
    .map(ownWords)
    .join('\n')
    .replaceAll(/[^\S\n]{2,}/g, ' ')
    .trim();
/** Whether the owner has said something after the event, in the talk or just to this run, and nothing but their own words. */
export function spokeAlone(r: Reader, runId: string, seq: number, scope: 'talk' | 'run'): boolean {
  const said = blocksOf(
    r
      .prepare(
        `SELECT m.blocks FROM events e JOIN messages m ON m.id = json_extract(e.payload, '$.message.id')
           JOIN devices d ON d.id = m.device_id
           JOIN runs root ON root.id = (SELECT coalesce(root_id, id) FROM runs WHERE id = ?1)
         WHERE e.type = 'message.created' AND e.seq > ?2 AND ${BY_HAND}
           AND e.thread_id = root.thread_id AND (?3 = 'talk' OR m.run_id = root.id)
         ORDER BY e.seq`,
      )
      .all([runId, seq, scope]),
  );
  const isOwn = (b: MessageBlock): boolean => b.type === 'text' && ownWords([b]) === b.text;
  return said.some((m) => ownWords(m).trim() !== '') && said.every((m) => m.every(isOwn));
}

type Word = { word: string; audience: string };
/** The longest first: "sister-in-law" is no "sister". */
const wordList = (a: Audiences): Word[] =>
  a.audiences
    .flatMap((x) => x.words.map((w) => ({ word: plain(w), audience: x.slug })))
    .sort((x, y) => y.word.length - x.word.length);
const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const OVER = /\b(?:not|no longer|former|ex)\b|'s\b|\bex-/;
const WRITE =
  '(?:text|message|write|e-?mail|mail|tell|ask|answer|ping|remind|thank|let|reply|send|reach|draft)';
const MINE = "(?:my|our|the|a|an)\\s+((?:[\\p{L}'-]+\\s+){0,2}?)";
/** What may follow "Nora is my friend". */
const ENDS_HERE =
  '(?=\\s*(?:$|[,.;:!?)]|(?:that|to|about|if|whether|when|for|from|at|who|whose|and|but|so)\\b))';
/** What may follow "Text Nora, my friend". Anything else is a clause about the friend: "my friend, Mia, is coming". */
const CLOSED = "(?=\\s*(?:$|[.;!?]|,(?!\\s*[\\p{L}'-]+\\s*,)|(?:that|to|about|if|whether)\\b))";
/** "Tell my sister Nora has no key" can be about two people. */
const GOES_ON =
  "(?!\\s+(?:is|was|has|had|will|can|can't|cannot|could|would|should|does|doesn't|did|didn't|won't|needs|wants|says|said)\\b)";

/**
 * What the owner calls this person in their own words. "My landlord Karl" and "Karl is our investor" are certain. "Text
 * Karl, my landlord, that" is a guess, as a comma can begin the message itself; so is "text my landlord", made only
 * where the words name nobody else in that way.
 */
export function calledIn(
  said: string,
  whom: Whom,
  audiences: Audiences,
  isOnly: boolean,
): { audience: string; by: 'said' | 'guess' } | null {
  const text = plain(said).replaceAll('\n', ' ');
  const words = wordList(audiences);
  const anyWord = words.map((x) => literal(x.word)).join('|');
  const own = namesOf(whom.name);
  const names = certain(whom, own).map((n) => `(?<![\\p{L}'-])${literal(n)}(?!['-]?\\p{L})`);
  // Somebody whom the owner keeps as "Mum" is called so by name.
  const title = words.find((w) => certain(whom, own).includes(w.word));
  if (title !== undefined && names.some((n) => new RegExp(n, 'u').test(text)))
    return { audience: title.audience, by: 'said' };
  const finds = (form: string): boolean => {
    const found = new RegExp(form, 'u').exec(text);
    return found !== null && !OVER.test(found[0]);
  };
  let guess: { audience: string; by: 'guess' } | null = null;
  for (const { word, audience } of words) {
    const w = `${literal(word)}(?!['-]?\\p{L})`;
    for (const name of names) {
      const before = `\\b${MINE}${w}\\s+(?:called\\s+|named\\s+)?${name}`;
      if (finds(`${before}${GOES_ON}`) || finds(`${name}\\s+is\\s+${MINE}${w}${ENDS_HERE}`))
        return { audience, by: 'said' };
      if (
        finds(before) ||
        finds(`${name}\\s*,\\s*${MINE}${w}${CLOSED}`) ||
        finds(`${name}\\s*\\(\\s*${MINE}${w}\\s*\\)`)
      )
        guess ??= { audience, by: 'guess' };
    }
  }
  if (guess !== null) return guess;
  // They are in the sentence themselves, so the word beside the verb is about somebody else.
  const isNamed = own.some((n) => ` ${text.replaceAll(/[^\p{L}-]+/gu, ' ')} `.includes(` ${n} `));
  if (!isOnly || isNamed) return null;
  // "the dentist" and "from school" are part of the news. Two people of the owner's leave it open who is meant.
  const isTheirs = new RegExp(
    `(?<![\\p{L}'])(?:my|our|his|her|their|[\\p{L}-]+'s)\\s+(?:[\\p{L}'-]+\\s+){0,2}?(?:${anyWord})(?!-?\\p{L})`,
    'gu',
  );
  const verb = new RegExp(`\\b${WRITE}\\b`, 'u').exec(text);
  if ([...text.matchAll(isTheirs)].length > 1 || verb === null) return null;
  const called = new RegExp(
    `^${WRITE}\\s+(?:an?\\s+(?:[\\p{L}]+\\s+)?(?:text|message|e-?mail|mail|note|line)\\s+)?(?:to\\s+|out to\\s+)?${MINE}(${anyWord})(?!['-]?\\p{L})`,
    'u',
  ).exec(text.slice(verb.index));
  if (called === null || OVER.test(called[0])) return null;
  const audience = words.find((x) => x.word === called[2])?.audience;
  return audience === undefined ? null : { audience, by: 'guess' };
}
/** The whole name, and the first name alone. */
const namesOf = (name: string | undefined): string[] => {
  const whole = plain(name ?? '');
  const [first = ''] = whole.split(' ');
  return [...new Set([whole, first])].filter((n) => n.length > 1);
};

/** Those by which nobody else can be meant. */
const certain = (whom: Whom, names: string[]): string[] =>
  whom.isShared === true ? names.filter((n) => n.includes(' ')) : names;

const PREDICATES: Readonly<Record<string, string>> = {
  ...{ spouse: 'family', child: 'family', parent: 'family', sibling: 'family' },
  ...{ works_with: 'colleague', reports_to: 'colleague' },
};
/**
 * What memory holds of this person, as the owner once said it: "Karl Berg, relation, landlord", or "owner, sibling,
 * Maya". Only rows of this space or of the owner everywhere, that every bot may know and nothing says is private.
 */
function inMemory(r: Reader, space: string, whom: Whom, audiences: Audiences, now: number): string | null {
  const [whole = '', first = whole] = namesOf(whom.name);
  if (whole === '' || certain(whom, [whole]).length === 0) return null;
  const words = wordList(audiences);
  const known = new Set(audiences.audiences.map((a) => a.slug));
  const rows = r
    .prepare(
      `SELECT id, subject, predicate, value FROM facts
       WHERE kind = 'fact' AND valid_to IS NULL AND origin = 'owner' AND sensitivity = 'normal' AND known_to IS NULL
         AND unsure = 0 AND scope IN ('owner', 'space:' || ?1) AND id NOT IN (${HIDDEN})
         AND (instr(lower(subject), ?2) > 0 OR (lower(subject) = 'owner' AND instr(lower(value), ?2) > 0))
       ORDER BY created_at DESC LIMIT 50`,
    )
    .all([space, first]);
  const isHim = (text: string): boolean => {
    const t = plain(text);
    if (t === whole) return true;
    return whom.isShared !== true && (whole === first ? t.split(' ')[0] === first : t === first);
  };
  // Two people of that name, and it tells nothing.
  const people = new Set(
    rows.map((f) => plain(String(f['subject']) === 'owner' ? String(f['value']) : String(f['subject']))),
  );
  if (whole === first && [...people].filter((p) => p.split(' ')[0] === first && p !== first).length > 1)
    return null;
  const today = dayIn(now, ownerZone(r));
  for (const f of rows) {
    const [subject, predicate, value] = [String(f['subject']), String(f['predicate']), String(f['value'])];
    if (!isSettled(r, { subject, predicate, id: String(f['id']) }, today)) continue;
    const [head = ''] = predicate.split('/');
    const spoken = plain(head.replaceAll('_', ' '));
    const named = (text: string): string | undefined =>
      words.find(
        ({ word }) =>
          wordsOf(text).join(' ').split(' ').length <= 6 &&
          new RegExp(`(?<![\\p{L}'-])${literal(word)}(?!['\\p{L}-])`, 'u').test(plain(text)),
      )?.audience;
    if (subject.toLowerCase() === 'owner' && isHim(value)) {
      const audience = PREDICATES[head] ?? words.find((w) => w.word === spoken)?.audience;
      if (audience !== undefined && known.has(audience)) return audience;
    }
    if (
      subject.toLowerCase() !== 'owner' &&
      isHim(subject) &&
      ['relation', 'role'].includes(head) &&
      !OVER.test(plain(value))
    ) {
      const audience = named(value);
      if (audience !== undefined) return audience;
    }
  }
  return null;
}

/** Who they were in the last message to this address of which the owner had said it. What code took for granted is not repeated. */
function before(r: Reader, space: string, whom: Whom): string | null {
  const row = r
    .prepare(
      `SELECT p.value ->> 'audience' AS audience FROM drafts d, json_each(d.context, '$.recipients') p
       WHERE d.space = ? AND p.value ->> 'handle' = ? AND p.value ->> 'audience' IS NOT NULL
         AND p.value ->> 'knownBy' IN ('said', 'confirmed') ORDER BY d.created_at DESC, d.id DESC LIMIT 1`,
    )
    .get([space, whom.handle]);
  return typeof row?.['audience'] === 'string' ? row['audience'] : null;
}

/** Their address is one of the owner's own firm. */
export const sameHouse = (handle: string, address: string): boolean => {
  const domain = /@[^@\s]+$/.exec(handle)?.[0].toLowerCase();
  return domain !== undefined && !PUBLIC.test(domain) && address.toLowerCase().endsWith(domain);
};

/**
 * Who somebody is to the owner, where the owner has not said it for good. Nothing asks for it: it follows from what the
 * owner says of them now, from what is stored with the person, from what they said before, from the last message, from
 * whom the owner seems to mean, and from the address. No word of a bot or a stranger counts, so nobody can talk themself into a voice.
 */
export function audienceFor(
  r: Reader,
  q: {
    space: string;
    whom: Whom;
    now: number;
    said: string;
    isOnly: boolean;
    audiences: Audiences;
    suggested?: string;
    /** The address of the account that it goes out from, when its name is one. */
    account: string;
  },
): Known | null {
  const called = calledIn(q.said, q.whom, q.audiences, q.isOnly);
  if (called?.by === 'said') return called;
  if (q.suggested !== undefined) return { audience: q.suggested, by: 'suggested' };
  const fact = inMemory(r, q.space, q.whom, q.audiences, q.now);
  if (fact !== null) return { audience: fact, by: 'fact' };
  const last = before(r, q.space, q.whom);
  if (last !== null) return { audience: last, by: 'before' };
  if (called !== null) return called;
  const { map } = q.audiences;
  const has = (audience: string): boolean => map.some((m) => m.space === q.space && m.audience === audience);
  if (has('logistics') && isRentalDesk(r, q.space, q.whom.handle))
    return { audience: 'logistics', by: 'domain' };
  return has('colleague') && sameHouse(q.whom.handle, q.account)
    ? { audience: 'colleague', by: 'domain' }
    : null;
}

// -- People

export interface Person {
  id: string;
  name: string;
  handles: string[];
  /** Those of them that no card has any more. They say who writes, and nobody is written to there unasked. */
  old: string[];
  /** From an address book of the owner, or from their own words. A text from outside makes nobody known. */
  isKnown: boolean;
  audience: string | null;
  confirmed: boolean;
  pin: string | null;
}
/** An entry is the address itself, or `{ value }` with more about it. */
export const addressIn = (h: Json): string | null => {
  if (typeof h === 'string') return h;
  const value = typeof h === 'object' && h !== null && !Array.isArray(h) ? (h['value'] ?? h['handle']) : null;
  return typeof value === 'string' ? value : null;
};
export function peopleOf(r: Reader, space: string): Person[] {
  return r
    .prepare(
      `SELECT id, name, handles, audience, audience_confirmed, voice_pin, origin FROM entities
       WHERE space = ? AND kind = 'person' AND merged_into IS NULL ORDER BY id`,
    )
    .all([space])
    .map((p) => ({
      ...{
        id: String(p['id']),
        name: String(p['name']),
        handles: entriesIn(p['handles']).map((h) => h.value),
      },
      old: entriesIn(p['handles']).flatMap((h) => (knownIn(h).old === true ? [h.value] : [])),
      isKnown: ['owner', 'imported'].includes(String(p['origin'])) || p['audience_confirmed'] === 1,
      audience: typeof p['audience'] === 'string' ? p['audience'] : null,
      confirmed: p['audience_confirmed'] === 1,
      pin: typeof p['voice_pin'] === 'string' ? p['voice_pin'] : null,
    }));
}
/** Whether one of these went to somebody who did not get another one. Nobody can tell it of one without its people. */
export function areApart(texts: readonly { handles: readonly string[] }[]): boolean {
  const known = texts.filter((x) => x.handles.length > 0);
  return known.some((a) =>
    known.some((b) => !a.handles.some((h) => b.handles.some((x) => sameHandle(x, h)))),
  );
}
/**
 * Those known people whom the owner told the bot to write to by name, where the bot gives an address that is none of
 * theirs. Of an address that the owner typed themself it is only who stands right beside it.
 */
export function toldToWrite(said: string, people: readonly Person[], handle: string): Person[] {
  const text = said.replaceAll(/[\u2018\u2019]/g, "'").replaceAll(/\s+/g, ' ');
  const at = literal(handle.trim());
  const isTyped = handle.includes('@') ? namesHandle(text, handle) : plain(text).includes(plain(handle));
  const toThem = new RegExp(`\\b${WRITE}\\s+(?:to\\s+)?(?:her|him|them)\\b`, 'iu').test(text);
  return people.filter((p) =>
    namesOf(p.name)
      .filter((n) => !SMALL_WORDS.has(n))
      .some((n) => {
        const name = `(?<![\\p{L}'-])${literal(n)}(?!['-]?\\p{L}|@)`;
        const forms = isTyped
          ? [
              `${name}[\\s,:(<]{1,3}(?:(?:at|on|under)\\s+)?${at}`,
              `${at}[\\s,:()>]{1,3}(?:(?:is|for)\\s+)?${name}`,
            ]
          : [`\\b${WRITE}\\s+(?:(?!${BEGINS}\\b)[\\p{L}'-]+\\s+){0,5}?${name}`, ...(toThem ? [name] : [])];
        return forms
          .flatMap((f) => [...text.matchAll(new RegExp(f, 'giu'))])
          .some((m) => {
            // "Nora Falk" is not Nora Lind.
            const surname = /^\s(\p{Lu}[\p{L}'-]+)/u.exec(text.slice(m.index + m[0].length))?.[1];
            return surname === undefined || wordsOf(plain(p.name)).includes(plain(surname));
          });
      }),
  );
}
/** What the message says begins there, and no name behind it is that of the reader. */
const BEGINS = '(?:that|if|whether|when|about|because|as)';

/** Known people whom somebody of this name can be taken for: "Nora" and "Nora L. Lind" for Nora Lind. */
export function takenFor<P extends { name: string }>(people: readonly P[], name: string, said: string): P[] {
  const words = wordsOf(plain(name.replace(TITLE, '')));
  const [first = ''] = words;
  const exact = namedLike(people, name);
  const found = exact.length > 0 ? exact : first === '' ? [] : namedLike(people, first);
  // The owner named somebody who has only the first name in common.
  const isNamed = words.length > 1 && ` ${wordsOf(plain(said)).join(' ')} `.includes(` ${words.join(' ')} `);
  return isNamed ? found.filter((p) => wordsOf(plain(p.name)).at(-1) === words.at(-1)) : found;
}
/** Those who have the first of these names, however much more of theirs is kept. */
export function sharing(people: readonly Person[], name: string): Person[] {
  const first = namesOf(name.replace(TITLE, '')).at(-1);
  return first === undefined ? [] : people.filter((p) => wordsOf(plain(p.name)).includes(first));
}
/** Those whom a name can mean: the whole name counts before a part of it. */
export function namedLike<P extends { name: string }>(people: readonly P[], name: string): P[] {
  const wanted = plain(name);
  const whole = people.filter((p) => plain(p.name) === wanted);
  return whole.length > 0
    ? whole
    : people.filter((p) => ` ${plain(p.name)} `.includes(` ${wanted} `) && wanted.length > 1);
}
