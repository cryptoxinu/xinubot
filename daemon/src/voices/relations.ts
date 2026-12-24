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

/** The words of the owner themself in what a run was asked, on a device in their hand. */
export function ownerWords(r: Reader, runId: string): string {
  return r
    .prepare(
      `SELECT m.blocks FROM messages m JOIN devices d ON d.id = m.device_id
       WHERE m.role = 'owner' AND m.source = 'owner' AND d.kind <> 'cli'
         AND m.run_id = (SELECT coalesce(root_id, id) FROM runs WHERE id = ?) ORDER BY m.rowid`,
    )
    .all([runId])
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
  '(?:text|message|write|e-?mail|mail|tell|ask|answer|ping|remind|thank|let|reply to|send|reach|draft)';

/** What the owner calls this person in their own words: "my landlord Karl", "Karl, our investor", "text my landlord". */
export function calledIn(said: string, whom: Whom, audiences: Audiences, isOnly: boolean): string | null {
  const text = plain(said).replaceAll('\n', ' ');
  const words = wordList(audiences);
  const names = namesOf(whom.name);
  for (const { word, audience } of words) {
    const w = literal(word);
    for (const name of names.map(literal)) {
      const before = new RegExp(
        `\\b(?:my|our|the|a|an)\\s+((?:[\\p{L}'-]+\\s+){0,2}?)${w}(?!['\\p{L}-])[,:]?\\s+(?:called\\s+)?${name}(?![\\p{L}])`,
        'u',
      ).exec(text);
      const after = new RegExp(
        `(?<![\\p{L}])${name}(?:\\s+is|\\s+was)?[,:(]?\\s+\\(?(?:my|our|the|a|an)\\s+((?:[\\p{L}'-]+\\s+){0,2}?)${w}(?!['\\p{L}-])`,
        'u',
      ).exec(text);
      const found = [before, after].find((m) => m !== null && !OVER.test(m[0]));
      if (found != null) return audience;
    }
  }
  if (!isOnly) return null;
  // Nobody is named beside the word, so it can only mean the one who gets it.
  const called = words.filter(({ word }) =>
    new RegExp(
      `\\b${WRITE}\\s+(?:a\\s+(?:text|message|mail|note)\\s+)?(?:to\\s+)?(?:my|our|the)\\s+${literal(word)}(?!['\\p{L}-])`,
      'u',
    ).test(text),
  );
  return new Set(called.map((c) => c.audience)).size === 1 ? (called[0]?.audience ?? null) : null;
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

/** Whom the last message to this address in this space was written for. */
function before(r: Reader, space: string, whom: Whom): string | null {
  const row = r
    .prepare(
      `SELECT p.value ->> 'audience' AS audience FROM drafts d, json_each(d.context, '$.recipients') p
       WHERE d.space = ? AND p.value ->> 'handle' = ? AND p.value ->> 'audience' IS NOT NULL
         AND p.value ->> 'knownBy' <> 'domain' ORDER BY d.created_at DESC, d.id DESC LIMIT 1`,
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
 * owner says now, from what is stored with the person, from what they said before, from the last message, and from the
 * address. No word of a bot or a stranger counts, so nobody can talk themself into a voice.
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
  const said = calledIn(q.said, q.whom, q.audiences, q.isOnly);
  if (said !== null) return { audience: said, by: 'said' };
  if (q.suggested !== undefined) return { audience: q.suggested, by: 'suggested' };
  const fact = inMemory(r, q.space, q.whom, q.audiences);
  if (fact !== null) return { audience: fact, by: 'fact' };
  const last = before(r, q.space, q.whom);
  if (last !== null) return { audience: last, by: 'before' };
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
