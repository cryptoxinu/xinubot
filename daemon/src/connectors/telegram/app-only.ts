import type { DigestCard } from '@xinu/proto';
import { type Kept, gradesOf } from '../../bots/delegation/comparison.ts';
import { sentencesOf } from '../../bots/delegation/sentences.ts';
import type { Reader } from '../../engine/rows.ts';
import { predicateOf } from '../../memory/predicates.ts';
import { isOwnText, isShown } from '../../memory/purge/texts.ts';
import { Stems } from '../../memory/retrieve/stems.ts';
import { HIDDEN, holds, plain } from '../../memory/tombstones.ts';

// The service can read every chat with the bot (rule S1). So codes and sign-in links, which the mask finds, whole digests and
// what an approval says stay in the paired app. What tells of somebody's health or money goes there by the owner's word alone.

/** So many of the newest cards of a kind are held against a text. */
const CARDS = 100;
/** The id of anything here that asks the owner for a yes. */
const ASKING = /(?<![a-z0-9])(?:act|crd|prp)_[0-9A-HJKMNP-TV-Z]{26}/i;

const word = (...of: string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${of.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
/** Whom it is said of. "You" alone is whoever reads it, and stands in most messages. */
const PERSON = word(
  ...['i', 'me', 'my', 'mine', 'we', 'us', 'our', 'your', 'he', 'him', 'his', 'she', 'her', 'they', 'their'],
  ...['ich', 'mir', 'mein\\p{L}*', 'wir', 'unser\\p{L}*', 'er', 'sie', 'ihr\\p{L}*', 'sein\\p{L}*'],
  ...[
    'yo',
    'mi',
    'mis',
    'estoy',
    'soy',
    'tengo',
    'está',
    'su',
    'je',
    'j',
    'mon',
    'ma',
    'mes',
    'suis',
    'elle',
  ],
);
/** What is of somebody's health or money. A bare amount is neither: "200 ml" is milk as well. */
const MATTER = word(
  ...['diagnos(?:ed|is|e|tiziert)', 'prescri(?:bed|ptions?)', 'medications?', 'antibiotics?'],
  ...['antidepressants?', 'insulin', 'chemo(?:therapy)?', 'biops(?:y|ies)', 'miscarriage', 'pregnan(?:t|cy)'],
  ...['psychiatrist', 'blood (?:type|group|pressure|sugar|tests?|results?)', '(?:test|lab|scan) results?'],
  ...['allergic to', 'cancer', 'hiv', 'diabet(?:es|ic)', 'epilep(?:sy|tic)', 'depression'],
  ...['\\d+ ?(?:mg|mcg|µg)'],
  ...['my (?:illness|condition|surgery|operation|therapy|therapist|symptoms|pills|allerg(?:y|ies))'],
  ...['schwanger', 'blutdruck', 'medikamente?', 'krebs', 'embarazada', 'alérgic[oa] a', 'enceinte'],
  ...['salary', 'payslips?', 'overdraft', 'bankrupt(?:cy)?', 'net worth', 'credit score', 'tax returns?'],
  ...['(?:my|our) (?:wages?|income|pension|savings|debts?|mortgage|loans?|investments|portfolio|pay)'],
  ...['earn (?:about |around )?[$€£]?\\d[\\d.,]*', 'make (?:about |around )?[$€£]\\d[\\d.,]*'],
  ...['make (?:about |around )?\\d[\\d.,]*k? (?:an?|per) (?:hour|day|week|month|year)'],
  ...['bank (?:accounts?|balance|statements?|details)', '(?:account|routing|card) (?:number|no\\.?)', 'iban'],
  ...['gehalt', 'kontonummer', 'salario', 'salaire'],
);
/** One rule for both. That a person is named anywhere in the text is enough: where it is not sure whose it is, it stays. */
const tellsOfSomebody = (text: string): boolean => MATTER.test(text) && PERSON.test(text);

/** The number of an account itself, whoever's it is. Its two check digits tell it from any other number of that form. */
const ACCOUNT = /(?<![\p{L}\p{N}])[a-z]{2}\d{2}(?: ?[a-z0-9]{4}){2,7}(?: ?[a-z0-9]{1,3})?(?![\p{L}\p{N}])/giu;
const isAccount = (found: string): boolean => {
  const all = found.replaceAll(' ', '').toUpperCase();
  const digits = `${all.slice(4)}${all.slice(0, 4)}`.replaceAll(/[A-Z]/g, (c) => `${c.charCodeAt(0) - 55}`);
  return BigInt(digits) % 97n === 1n;
};

export class AppOnly {
  readonly #stems = new Stems();

  /** Whether something stands in a text that never leaves the app, whoever orders it. The owner can still copy it. */
  holds(r: Reader, text: string): boolean {
    return ASKING.test(text) || isDigest(r, plain(text)) || isApproval(r, plain(text));
  }
  /** What in a text tells of somebody's health or money, for the policy to ask about. Null: nothing. In doubt it does. */
  tells(r: Reader, text: string): string | null {
    const isPrivate = (s: string): boolean =>
      tellsOfSomebody(s) ||
      [...s.matchAll(ACCOUNT)].some(([found]) => isAccount(found)) ||
      this.#tellsKept(r, s);
    if (!isPrivate(text)) return null;
    const said = sentencesOf(text).filter(isPrivate).join('').trim();
    // Two sentences can tell it only together.
    return said === '' ? text : said;
  }
  /** What is kept of the owner's health and money, and what they have called sensitive themselves. */
  #tellsKept(r: Reader, text: string): boolean {
    const kept: Kept[] = r
      .prepare(
        `SELECT DISTINCT predicate, value FROM facts
         WHERE sensitivity = 'sensitive' AND value <> '(none)' AND id NOT IN (${HIDDEN})`,
      )
      .all([])
      .map((x) => ({ predicate: String(x['predicate']), value: String(x['value']) }))
      .filter(({ predicate }) => {
        const kind = predicateOf(predicate)?.sensitive ?? null;
        return kind === null || kind === 'health' || kind === 'money';
      });
    return gradesOf(this.#stems, text, kept).some((g) => g.anywhere === 'sure' || g.shown === 'sure');
  }
  close(): void {
    this.#stems.close();
  }
}

const bodiesOf = (r: Reader, kind: 'digest' | 'approval'): unknown[] =>
  r
    .prepare('SELECT body FROM cards WHERE kind = ? ORDER BY rowid DESC LIMIT ?')
    .all([kind, CARDS])
    .map((x) => JSON.parse(String(x['body'])) as unknown);
const textIn = (v: unknown): string => (typeof v === 'string' ? plain(v) : '');
/** Most of the lines of one digest. One of several is news that the owner passes on. */
function isDigest(r: Reader, text: string): boolean {
  return bodiesOf(r, 'digest').some((body) => {
    // One that was purged has no items any more.
    const { items } = body as Partial<DigestCard>;
    if (!Array.isArray(items)) return false;
    // A few words that anybody could say are a line only beside another one.
    const isLine = items.length === 1 ? isOwnText : isShown;
    const told = items.filter((i) =>
      [textIn(i.summary), textIn(i.title)].some((said) => isLine(said) && holds(text, said)),
    );
    return told.length * 2 > items.length;
  });
}
const isApproval = (r: Reader, text: string): boolean =>
  bodiesOf(r, 'approval').some((body) => {
    const said = textIn((body as { summary?: unknown }).summary);
    return isOwnText(said) && holds(text, said);
  });
