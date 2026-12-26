import type { MessageBlock } from '@xinu/proto';
import { plainWords } from '../browser/write-words.ts';
import { HIDDEN } from '../memory/tombstones.ts';
import { ownMessages } from '../web/address-record.ts';
import type { Case } from './case.ts';
import { EVERYDAY } from './errand-names.ts';
import { ownWords } from './named-sites.ts';

/** Longer than this is no search. */
const MOST = 128;
const MOST_FACTS = 5000;
const MOST_WORDS = 16;
/** Facts that say who the owner is, where they live, how they are reached, or whom they know. No search needs them. */
const PERSONAL =
  'name nickname pronouns birthday anniversary place phone email preferred_contact relation spouse child parent sibling passport identity_number salary debt savings bank allergic_to condition medication doctor blood_type said'.split(
    ' ',
  );
const DAY =
  /^(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./-]\d{1,2}[./-](?:\d{2}|\d{4})|\d{4}-\d{2}|\d{1,2}:\d{2}(?:\s?[ap]m)?)$/i;

/** The words of the owner that this task goes by: those of its talk and of the one that began it. */
export function ownTexts(c: Case): MessageBlock[][] {
  const root = c.t.prepare('SELECT thread_id FROM runs WHERE id = ?').get([c.run.rootId])?.['thread_id'];
  return [...new Set([c.run.threadId, String(root)])].flatMap((threadId) => ownMessages(c.t, { threadId }));
}

/**
 * Whether a text for a search comes from the owner or tells nothing of them (R-540): a day or a number, words that the
 * owner used here beside words that everybody uses, something remembered that this space may use, or what stood in a
 * public result of this task. A mail address, a telephone number or a long number is never such a text.
 */
export function isTold(c: Case, typed: { text: string; fromResults?: true }): boolean {
  const text = typed.text.trim();
  if (text === '' || DAY.test(text)) return true;
  if (text.length > MOST || text.includes('@') || /\d(?:[\s().+/-]*\d){6}/.test(text)) return false;
  const words = plainWords(text);
  if (words === null || words.length > MOST_WORDS) return false;
  // Three letters are an airport or a currency.
  if (/^[A-Z]{3}$/.test(text) || words.every((w) => EVERYDAY.has(w) || isCount(w))) return true;
  if (typed.fromResults === true) return true;
  const own = new Set(
    ownTexts(c)
      .flatMap((m) => m.flatMap(ownWords))
      .flatMap((w) => plainWords(w) ?? []),
  );
  const isOwn = (w: string): boolean => own.has(w) || stems(w).some((s) => own.has(s));
  if (words.every((w) => isOwn(w) || EVERYDAY.has(w) || isCount(w))) return true;
  return isRemembered(c, words.join(' '));
}
/** How many, how much, or a year. A longer number that is not round could be anybody's. */
const isCount = (w: string): boolean => /^(?:\d{1,3}0{0,3}|(?:19|20)\d\d)$/.test(w);
/** "flights" for "flight" and the other way round. */
const stems = (w: string): string[] =>
  w.length < 4
    ? []
    : [`${w}s`, `${w}es`, `${w}n`, `${w}en`, w.replace(/(?:es|s|en|n)$/, ''), w.replace(/s$/, '')];

/** A fact that is in force, not sensitive, known to this bot and of this space or the owner's own. */
function isRemembered(c: Case, phrase: string): boolean {
  const { bot, space } = c.run;
  const scopes = ['owner', `space:${space}`, `bot:${bot}@${space}`];
  return c.t
    .prepare(
      `SELECT f.value, f.predicate FROM facts f
       WHERE f.scope IN (?, ?, ?) AND f.valid_to IS NULL AND f.superseded_by IS NULL AND f.sensitivity = 'normal'
         AND f.origin <> 'untrusted' AND f.vault_ref IS NULL
         AND (f.known_to IS NULL OR EXISTS (SELECT 1 FROM json_each(f.known_to) WHERE value = ?))
         AND f.id NOT IN (${HIDDEN}) ORDER BY f.valid_from DESC LIMIT ?`,
    )
    .all([...scopes, bot, MOST_FACTS])
    .some((f) => {
      if (PERSONAL.includes(String(f['predicate']).split('/', 1)[0] ?? '')) return false;
      return ` ${(plainWords(String(f['value'])) ?? []).join(' ')} `.includes(` ${phrase} `);
    });
}
