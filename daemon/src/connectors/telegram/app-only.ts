import type { DigestCard } from '@xinu/proto';
import { type Kept, gradesOf } from '../../bots/delegation/comparison.ts';
import type { Reader } from '../../engine/rows.ts';
import { predicateOf } from '../../memory/predicates.ts';
import { isOwnText, isShown } from '../../memory/purge/texts.ts';
import { Stems } from '../../memory/retrieve/stems.ts';
import { HIDDEN, holds, plain } from '../../memory/tombstones.ts';

// What stays in the paired app, as the service can read every chat with the bot (rule S1). Codes and sign-in links are found
// by the mask. Here is the rest: what the owner's health and money are, whole digests, and what an approval says.

/** So many of the newest cards of a kind are held against a text. */
const CARDS = 100;
/** The id of anything here that asks the owner for a yes. */
const ASKING = /(?<![a-z0-9])(?:act|crd|prp)_[0-9A-HJKMNP-TV-Z]{26}/i;

const word = (...of: string[]): RegExp =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${of.join('|')})(?![\\p{L}\\p{N}])`, 'iu');
const HEALTH = word(
  ...[
    'diagnos(?:ed|is|e|tiziert)',
    'prescri(?:bed|ptions?)',
    'medications?',
    'antibiotics?',
    'antidepressants?',
  ],
  ...['insulin', 'chemo(?:therapy)?', 'biops(?:y|ies)', 'miscarriage', 'pregnan(?:t|cy)', 'psychiatrist'],
  ...['blood (?:type|group|pressure|sugar|tests?|results?)', '(?:test|lab|scan) results?', 'allergic to'],
  ...['cancer', 'hiv', 'diabet(?:es|ic)', 'epilep(?:sy|tic)', 'depression', '\\d+ ?(?:mg|mcg|µg|ml)'],
  ...['my (?:illness|condition|surgery|operation|therapy|therapist|symptoms|pills|allerg(?:y|ies))'],
  ...['schwanger', 'blutdruck', 'medikamente?', 'krebs', 'embarazada', 'alérgic[oa] a', 'enceinte'],
);
const MONEY = word(
  ...['salary', 'payslips?', 'overdraft', 'bankrupt(?:cy)?', 'net worth', 'credit score', 'tax returns?'],
  ...['(?:my|our) (?:wages?|income|pension|savings|debts?|mortgage|loans?|investments|portfolio|pay)'],
  ...[
    'i (?:earn|make) (?:about |around )?[$€£]?\\d[\\d.,]*',
    'bank (?:accounts?|balance|statements?|details)',
  ],
  ...['(?:account|routing|card) (?:number|no\\.?)', 'iban', 'gehalt', 'kontonummer', 'salario', 'salaire'],
  // The number of an account itself.
  '[a-z]{2}\\d{2}(?: ?[a-z0-9]{4}){3,7}(?: ?[a-z0-9]{1,3})?',
);

export class AppOnly {
  readonly #stems = new Stems();

  /** Whether any of it stands in a text. In doubt it does: the owner can still copy it and send it by hand. */
  holds(r: Reader, text: string): boolean {
    if (HEALTH.test(text) || MONEY.test(text) || ASKING.test(text)) return true;
    return this.#tellsKept(r, text) || isDigest(r, plain(text)) || isApproval(r, plain(text));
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
