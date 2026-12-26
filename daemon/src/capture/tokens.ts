/** One word, one number or one sign of a sentence, and where it stands. Commas and points between words are left out. */
export interface Token {
  kind: 'word' | 'number' | 'sign';
  /** In small letters, with a plain apostrophe. */
  word: string;
  from: number;
  to: number;
}

const TOKEN =
  /(?<number>\d+(?:[.,:'’]\d+)*)|(?<word>\p{L}+(?:['’-]\p{L}+)*)|(?<sign>[^\s\p{L}\p{N},.!;:"“”„()'’…])/gu;
/** Pictures that people put behind a sentence. Those that say no stay, as what they say is not read. */
const DECORATION = /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f/u;
const SAYS_NO = /[❌🚫⛔👎✖❓❔]/u;

export const tokensOf = (text: string): Token[] =>
  [...text.matchAll(TOKEN)].flatMap((m): Token[] => {
    const kind =
      m.groups?.['number'] !== undefined ? 'number' : m.groups?.['word'] !== undefined ? 'word' : 'sign';
    if (kind === 'sign' && DECORATION.test(m[0]) && !SAYS_NO.test(m[0])) return [];
    // "Coffee - 4.20": a dash that stands alone is a comma, and one before a number is a minus.
    if (/[-–—]/.test(m[0]) && /\s$/.test(text.slice(0, m.index)) && /^\s/.test(text.slice(m.index + 1)))
      return [];
    return [
      {
        ...{ kind, word: m[0].toLowerCase().replaceAll('’', "'") },
        ...{ from: m.index, to: m.index + m[0].length },
      },
    ];
  });

/** Where this phrase ends that begins at `i`, or null. */
export function phraseEnd(all: readonly Token[], i: number, phrase: readonly string[]): number | null {
  if (phrase.length === 0 || i + phrase.length > all.length) return null;
  return phrase.every((w, n) => all[i + n]?.word === w) ? i + phrase.length : null;
}
