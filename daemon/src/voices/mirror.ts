import { plain, wordsOf } from './normalise.ts';
import type { Mirror } from './types.ts';

const GREET =
  'hi|hiya|hey|hello|hallo|dear|morning|afternoon|evening|good (?:morning|afternoon|evening)|yo|hola|buenas|buenos d[ií]as|estimad[oa]|querid[oa]|bonjour|salut|cher|chère|bonsoir|guten (?:tag|morgen|abend)|liebe[r]?|servus|moin|sehr geehrte[r]?|ciao|buongiorno|gentile|car[oa]|ol[aá]|oi|hoi|beste|dag|hej|hei|cześć';
const NOT_A_NAME = new Set([
  'there',
  'all',
  'both',
  'everyone',
  'everybody',
  'team',
  'folks',
  'guys',
  'again',
  'you',
  'two',
]);
// The longest first, so that "thanks again" is not "thanks" with a name behind it.
const OFF =
  'mit freundlichen grüßen|warmest regards|yours sincerely|cordiali saluti|thanks so much|muchas gracias|merci beaucoup|thanks again|thanks a lot|all the best|best regards|kind regards|warm regards|lots of love|see you soon|see you then|cordialement|many thanks|best wishes|yours truly|bien à vous|vielen dank|liebe grüße|viele grüße|beste grüße|obrigad[oa]|speak soon|hälsningar|pozdrawiam|thank you|much love|talk soon|take care|sincerely|un abrazo|un saludo|à bientôt|danke dir|love you|a presto|groetjes|regards|see you|gracias|saludos|bedankt|thanks|cheers|x{1,3}|see ya|abrazo|grazie|saluti|abraço|dzięki|yours|later|besos|merci|bises|danke|groet|best|love|xoxo|gruß|tack|thx|bye|mfg|tak|ta|lg|vg';
const NAME = String.raw`[\p{L}][\p{L}'’.-]*`;

const GREETING_LINE = new RegExp(`^(?:${GREET})(?![\\p{L}\\p{N}])`, 'iu');
/** At the beginning of the first sentence, as in "Hey Tom, are you in?". */
const INLINE = new RegExp(
  `^(?:${GREET})(?:\\s+(?:${NAME})(?:\\s+(?:${NAME}))?)?\\s*[,!:\\u2013\\u2014-]+\\s+|^(?:${GREET})\\s+\\p{Lu}[\\p{L}'’-]*\\.?\\s+(?=\\p{L})`,
  'iu',
);
const OFF_LINE = new RegExp(`^(?:${OFF})(?:[,!.]*\\s+(?:${NAME}))?\\s*[,.!]*$`, 'iu');
const OFF_START = new RegExp(`^(?:${OFF})(?![\\p{L}\\p{N}])`, 'iu');
const OFF_END = new RegExp(`(?<=[.!?…\\n]\\s*)(?:${OFF})(?:[,]?\\s+\\p{Lu}[\\p{L}'’-]*)?\\s*[.!]*$`, 'iu');
const MOST_WORDS = 5;

export interface Part {
  /** As it stands there. */
  text: string;
  /** Small letters, no mark at the end, `{first}` or `{owner}` for a name. */
  form: string;
  from: number;
  to: number;
  /** On the line of the sentence beside it. */
  inline: boolean;
}

const isNameAlone = (line: string): boolean => {
  const words = wordsOf(line);
  return (
    words.length > 0 &&
    words.length <= 3 &&
    /^[\p{L}\s'’.-]+,?$/u.test(line) &&
    !/[.!?]$/.test(line.length > 2 ? line : '') &&
    words.every((w) => /^\p{Lu}/u.test(w))
  );
};
const bare = (s: string): string => plain(s).replace(/[\s,.!:;\u2013\u2014-]+$/u, '');

function greetingForm(line: string): string {
  const text = bare(line);
  const word = GREETING_LINE.exec(text)?.[0];
  if (word === undefined) return '{first}';
  const rest = text
    .slice(word.length)
    .replace(/^[\s,]+/, '')
    .split(/\s+/)
    .filter((w) => w !== '');
  if (rest.length === 0) return word;
  return rest.every((w) => NOT_A_NAME.has(w)) ? `${word} ${rest.join(' ')}` : `${word} {first}`;
}

/** The greeting that a message begins with. Null when it begins with what it has to say. */
export function openingOf(text: string): Part | null {
  const lead = /^\s*/.exec(text)?.[0].length ?? 0;
  const line = text.slice(lead).split('\n', 1)[0] ?? '';
  const rest = text.slice(lead + line.length);
  const at = (length: number, inline: boolean): Part => {
    const part = text.slice(lead, lead + length).trimEnd();
    return { text: part, form: greetingForm(part), from: lead, to: lead + length, inline };
  };
  if (rest.trim() !== '' && wordsOf(line).length <= MOST_WORDS) {
    const greets = GREETING_LINE.test(line) && !/[?]\s*$/.test(line);
    if (greets || isNameAlone(line.trim()) || /^[\p{Lu}][\p{L}'’\s-]{0,40},\s*$/u.test(line))
      return at(line.length, false);
  }
  const inline = INLINE.exec(text.slice(lead));
  return inline === null || inline[0].length >= text.trimEnd().length - lead
    ? null
    : at(inline[0].length, true);
}

/** The words and the name that a message ends with. */
export function closingOf(text: string): Part | null {
  const body = text.trimEnd();
  const lines = body.split('\n');
  const last = lines.at(-1) ?? '';
  const filled = lines.flatMap((l, i) => (l.trim() === '' ? [] : [i]));
  const part = (from: number, inline: boolean): Part => {
    const words = body.slice(from).trim();
    return { text: words, form: closingForm(words), from, to: body.length, inline };
  };
  const startOf = (line: number): number => lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0);
  if (filled.length >= 2) {
    const [before, n] = [filled.at(-2) ?? 0, lines.length - 1];
    const isOff = (l: string): boolean => wordsOf(l).length <= MOST_WORDS && OFF_LINE.test(l.trim());
    const above = lines[before] ?? '';
    const isName = isNameAlone(last.trim());
    // Under such a line the last one says who writes, a person or "The team".
    const signs = isName || (wordsOf(last).length <= MOST_WORDS - 1 && !/[.!?]\s*$/.test(last));
    if (signs && filled.length >= 3 && isOff(above)) return part(startOf(before), false);
    if (isOff(last)) return part(startOf(n), false);
    if (isName && n - before > 1) return part(startOf(n), false);
  }
  const inline = OFF_END.exec(body);
  return inline === null || body.slice(0, inline.index).trim() === '' ? null : part(inline.index, true);
}
function closingForm(words: string): string {
  return words
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((line) => {
      const text = bare(line);
      const word = OFF_START.exec(text)?.[0];
      if (word === undefined) return '{owner}';
      return text.length === word.length ? word : `${word} {owner}`;
    })
    .join('\n');
}

/** The forms that a card gives, as they are found in a text: with the name, and as they stand when nobody knows it. */
export const openingForms = (greeting: readonly string[]): string[] =>
  greeting.flatMap((g) => {
    const form = greetingForm(g);
    return [form, form.replace(' {first}', '')];
  });
export const closingForms = (signOff: readonly string[]): string[] =>
  signOff.flatMap((s) => {
    const form = closingForm(s.replaceAll('{owner}', 'Owner'));
    return [form, form.replace(/[\n ]?\{owner\}/, '')];
  });

/** A greeting or an end as it is written, with the place for a name in the place of the name. '' is none. */
export function withNames(part: Part | null, name: '{first}' | '{owner}'): string {
  if (part === null) return '';
  if (!part.form.includes(name)) return part.text;
  const lines = part.text.split('\n').filter((l) => l.trim() !== '');
  const mark = /[\s,.!:;\u2013\u2014-]*$/u;
  return lines
    .map((line, i) => {
      if (i < lines.length - 1) return line;
      const word = (name === '{first}' ? GREETING_LINE : OFF_START).exec(line)?.[0] ?? '';
      const between = /^[\s,]*/u.exec(line.slice(word.length))?.[0] ?? '';
      return `${word}${between}${name}${mark.exec(line)?.[0].trimEnd() ?? ''}`;
    })
    .join('\n');
}

/** The habits of the owner's own last messages to somebody. Null without one. */
export function mirrorOf(ownLast: readonly string[]): Mirror | null {
  if (ownLast.length === 0) return null;
  return {
    opens: ownLast.map((t) => openingOf(t)?.form ?? ''),
    closes: ownLast.map((t) => closingOf(t)?.form ?? ''),
    words: ownLast.map((t) => wordsOf(t).length),
  };
}

/** How the owner addresses the reader in one of these, as "Hey Tom," does. */
export function addressedAs(ownLast: readonly string[]): string | null {
  for (const text of ownLast) {
    const open = openingOf(text);
    if (open === null || !open.form.includes('{first}')) continue;
    const words = open.text.replace(GREETING_LINE, '').match(/[\p{L}][\p{L}'’-]*/gu) ?? [];
    if (words[0] !== undefined) return words[0];
  }
  return null;
}
