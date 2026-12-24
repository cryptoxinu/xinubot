import type { Json } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { handleOf } from '../policy/case.ts';
import { plain, wordsOf } from './normalise.ts';
import type { Audiences, KnownBy } from './types.ts';

/** Everybody can have an address there, so it says nothing of who somebody is. */
const PUBLIC =
  /@(?:g(?:oogle)?mail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton(?:mail)?|pm|gmx|web|aol|fastmail|hey|zoho|mail)\.[a-z.]+$/i;

export interface Whom {
  handle: string;
  name?: string;
}
export interface Known {
  audience: string;
  by: KnownBy;
}

/** The words of the owner themself in what a run was asked, on a device in their hand. `after`: only those since then. */
export function ownerWords(r: Reader, runId: string, after = -1): string {
  return r
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli'
         AND m.run_id = (SELECT coalesce(root_id, id) FROM runs WHERE id = ?) AND m.created_at > ?
       ORDER BY m.rowid`,
    )
    .all([runId, after])
    .flatMap(
      (row) => JSON.parse(String(row['blocks'])) as { type: string; text?: string; inputKind?: string }[],
    )
    .flatMap((b) =>
      b.type === 'text' && ['typed', 'spoken'].includes(b.inputKind ?? '') ? [b.text ?? ''] : [],
    )
    .join('\n');
}

type Word = { word: string; audience: string };
/** The longest first: "sister-in-law" is no "sister". */
const wordList = (a: Audiences): Word[] =>
  a.audiences
    .flatMap((x) => x.words.map((w) => ({ word: plain(w), audience: x.slug })))
    .sort((x, y) => y.word.length - x.word.length);
const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const OVER = /\b(?:not|no longer|former|ex)\b|'s\b|\bex-/;
const WRITE =
  '(?:text|message|write|e-?mail|mail|tell|ask|answer|ping|remind|thank|let|reply|send|reach|draft)';
const MINE = "(?:my|our|the|a|an)\\s+((?:[\\p{L}'-]+\\s+){0,2}?)";
/** What may follow "Nora, my friend". Anything else begins a sentence about the friend. */
const ENDS_HERE = '(?=\\s*(?:$|[,.;:!?)]|(?:that|to|about|if|whether|when|for|from|at|who|whose)\\b))';

/**
 * What the owner calls this person in their own words. By name it is certain: "my landlord Karl", "Karl, our investor".
 * "Text my landlord" is a guess of who is meant, made only where the words name nobody else in that way.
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
  const names = own.map((n) => `(?<![\\p{L}'-])${literal(n)}(?!['-]?\\p{L})`);
  // Somebody whom the owner keeps as "Mum" is called so by name.
  const title = words.find((w) => own.includes(w.word));
  if (title !== undefined && names.some((n) => new RegExp(n, 'u').test(text)))
    return { audience: title.audience, by: 'said' };
  for (const { word, audience } of words) {
    const w = `${literal(word)}(?!['-]?\\p{L})`;
    for (const name of names) {
      const before = new RegExp(`\\b${MINE}${w}[,:]?\\s+(?:called\\s+)?${name}`, 'u').exec(text);
      const after = new RegExp(
        `${name}(?:\\s+(?:is|was)\\s+|\\s*[,:(]\\s*)${MINE}${w}${ENDS_HERE}`,
        'u',
      ).exec(text);
      if ([before, after].some((m) => m !== null && !OVER.test(m[0]))) return { audience, by: 'said' };
    }
  }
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

const PREDICATES: Readonly<Record<string, string>> = {
  ...{ spouse: 'family', child: 'family', parent: 'family', sibling: 'family' },
  ...{ works_with: 'colleague', reports_to: 'colleague' },
};
/**
 * What memory holds of this person, as the owner once said it: "Karl Berg, relation, landlord", or "owner, sibling,
 * Maya". Only rows of this space or of the owner everywhere, that every bot may know and nothing says is private.
 */
function inMemory(r: Reader, space: string, whom: Whom, audiences: Audiences): string | null {
  const names = namesOf(whom.name);
  const [whole = '', first = whole] = names;
  if (whole === '') return null;
  const words = wordList(audiences);
  const known = new Set(audiences.audiences.map((a) => a.slug));
  const rows = r
    .prepare(
      `SELECT subject, predicate, value FROM facts
       WHERE kind = 'fact' AND valid_to IS NULL AND origin = 'owner' AND sensitivity = 'normal' AND known_to IS NULL
         AND unsure = 0 AND scope IN ('owner', 'space:' || ?1) AND id NOT IN (${HIDDEN})
         AND (instr(lower(subject), ?2) > 0 OR (lower(subject) = 'owner' AND instr(lower(value), ?2) > 0))
       ORDER BY created_at DESC LIMIT 50`,
    )
    .all([space, first]);
  const isHim = (text: string): boolean => {
    const t = plain(text);
    return t === whole || (whole === first ? t.split(' ')[0] === first : t === first);
  };
  // Two people of that name, and it tells nothing.
  const people = new Set(
    rows.map((f) => plain(String(f['subject']) === 'owner' ? String(f['value']) : String(f['subject']))),
  );
  if (whole === first && [...people].filter((p) => p.split(' ')[0] === first && p !== first).length > 1)
    return null;
  for (const f of rows) {
    const [subject, predicate, value] = [String(f['subject']), String(f['predicate']), String(f['value'])];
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
  const fact = inMemory(r, q.space, q.whom, q.audiences);
  if (fact !== null) return { audience: fact, by: 'fact' };
  const last = before(r, q.space, q.whom);
  if (last !== null) return { audience: last, by: 'before' };
  if (called !== null) return called;
  const { map } = q.audiences;
  const hasColleagues = map.some((m) => m.space === q.space && m.audience === 'colleague');
  return hasColleagues && sameHouse(q.whom.handle, q.account)
    ? { audience: 'colleague', by: 'domain' }
    : null;
}

// -- People

export interface Person {
  id: string;
  name: string;
  handles: string[];
  audience: string | null;
  confirmed: boolean;
  pin: string | null;
}
/** An entry is the address itself, or `{ value }` with more about it. */
const handlesIn = (json: unknown): string[] =>
  (JSON.parse(String(json)) as Json[]).flatMap((h) => {
    if (typeof h === 'string') return [h];
    const value =
      typeof h === 'object' && h !== null && !Array.isArray(h) ? (h['value'] ?? h['handle']) : null;
    return typeof value === 'string' ? [value] : [];
  });
export function peopleOf(r: Reader, space: string): Person[] {
  return r
    .prepare(
      `SELECT id, name, handles, audience, audience_confirmed, voice_pin FROM entities
       WHERE space = ? AND kind = 'person' AND merged_into IS NULL ORDER BY id`,
    )
    .all([space])
    .map((p) => ({
      ...{ id: String(p['id']), name: String(p['name']), handles: handlesIn(p['handles']) },
      audience: typeof p['audience'] === 'string' ? p['audience'] : null,
      confirmed: p['audience_confirmed'] === 1,
      pin: typeof p['voice_pin'] === 'string' ? p['voice_pin'] : null,
    }));
}
/** Capitals before the @ make another address, and the way in which a number is written makes none (R-024). */
export const sameHandle = (a: string, b: string): boolean => handleForm(a) === handleForm(b);
const handleForm = (h: string): string =>
  /^[+\d][\d\s()./-]+$/.test(h) ? h.replace(/[^\d+]/g, '') : handleOf(h);
/** Those whom a name can mean: the whole name counts before a part of it. */
export function namedLike(people: readonly Person[], name: string): Person[] {
  const wanted = plain(name);
  const whole = people.filter((p) => plain(p.name) === wanted);
  return whole.length > 0
    ? whole
    : people.filter((p) => ` ${plain(p.name)} `.includes(` ${wanted} `) && wanted.length > 1);
}
