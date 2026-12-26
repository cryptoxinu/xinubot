/** Letters of other scripts that look like Latin ones, as they are when small. */
const ALIKE: Readonly<Record<string, string>> = {
  ...{ а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h' },
  ...{ в: 'b', к: 'k', м: 'm', н: 'h', т: 't', ԛ: 'q', ԝ: 'w' },
  ...{ α: 'a', ε: 'e', ο: 'o', ρ: 'p', ν: 'v', υ: 'u', ι: 'i', κ: 'k', τ: 't', χ: 'x', γ: 'y', η: 'n' },
};
const QUOTES: Readonly<Record<string, string>> = {
  ...{ '‘': "'", '’': "'", '‚': "'", '‛': "'", ʼ: "'", '′': "'", '`': "'", '´': "'" },
  ...{ '“': '"', '”': '"', '„': '"', '«': '"', '»': '"' },
};
const HIDDEN = /\p{Cf}|\u034f|\u17b4|\u17b5|[\u115f\u1160\u3164]|[\ufe00-\ufe0f]/u;
const LATIN = /\p{Script=Latin}/u;

export interface Normal {
  text: string;
  /** Where each sign of `text` stands in what was given. One more at the end, for the end. */
  at: readonly number[];
}

/**
 * One form for all that a reader takes for the same: small letters, straight quotes, single spaces, no hidden signs, and
 * the letters of another script that stand in a Latin word as the Latin ones that they look like. Lines stay lines.
 */
export function normalise(given: string): Normal {
  const signs: string[] = [];
  const at: number[] = [];
  let i = 0;
  for (const sign of given) {
    const from = i;
    i += sign.length;
    if (HIDDEN.test(sign)) continue;
    const plain = (QUOTES[sign] ?? sign).normalize('NFKC').toLowerCase();
    for (const c of plain) {
      const one = QUOTES[c] ?? c;
      const isSpace = /\s/u.test(one);
      const before = signs.at(-1);
      if (isSpace) {
        const line = one === '\n';
        if (before === '\n' || (before === ' ' && !line)) continue;
        if (before === ' ' && line) {
          signs.pop();
          at.pop();
        }
        if (signs.length === 0) continue;
        signs.push(line ? '\n' : ' ');
      } else signs.push(one);
      at.push(from);
    }
  }
  while (signs.at(-1) === ' ' || signs.at(-1) === '\n') {
    signs.pop();
    at.pop();
  }
  latin(signs);
  at.push(given.length);
  // A sign outside the first plane takes two places of a string.
  const spread = signs.flatMap((s, n) => Array.from({ length: s.length }, () => at[n] ?? 0));
  return { text: signs.join(''), at: [...spread, given.length] };
}

/** In a word that has both, the letters that look Latin are Latin. A word of another script alone stays what it is. */
function latin(signs: string[]): void {
  let start = 0;
  for (let i = 0; i <= signs.length; i++) {
    if (i < signs.length && /[\p{L}\p{M}]/u.test(signs[i] ?? '')) continue;
    const word = signs.slice(start, i);
    if (word.some((c) => LATIN.test(c)) && word.some((c) => ALIKE[c] !== undefined))
      word.forEach((c, n) => (signs[start + n] = ALIKE[c] ?? c));
    start = i + 1;
  }
}

/** The normal form alone. */
export const plain = (text: string): string => normalise(text).text;

/** Words, with the apostrophes and hyphens inside them. */
export const wordsOf = (text: string): string[] =>
  text.match(/[\p{L}\p{N}]+(?:['’.-][\p{L}\p{N}]+)*/gu) ?? [];

/** English words that say nothing of what a text is about. */
export const SMALL_WORDS: ReadonlySet<string> = new Set(
  "the a an and or but to of in on at for with from by as is are was were be been it this that these those i you we they he she my your our their me us them so if then than not no do does did have has had will would can could should about into over only just merely very really also too more some any all there here what when where who how it's that's isn't".split(
    ' ',
  ),
);

const literal = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const MOST_FORMS = 2_000;
/** The lists are the same for every draft. */
const forms = new Map<string, RegExp>();
/** Finds a phrase in normal text as whole words. Any space of the phrase may be a line end. */
export function phraseIn(phrase: string): RegExp {
  const known = forms.get(phrase);
  if (known !== undefined) return known;
  if (forms.size >= MOST_FORMS) forms.clear();
  const form = formOf(phrase);
  forms.set(phrase, form);
  return form;
}
function formOf(phrase: string): RegExp {
  const p = plain(phrase);
  const [first = '', last = ''] = [[...p][0], [...p].at(-1)];
  const edge = (c: string): boolean => /[\p{L}\p{N}]/u.test(c);
  return new RegExp(
    `${edge(first) ? "(?<![\\p{L}\\p{N}'])" : ''}${literal(p).replace(/\s+/g, '\\s+')}${edge(last) ? '(?![\\p{L}\\p{N}])' : ''}`,
    'gu',
  );
}

/** The longest run of words that both texts have, as the words of the first. */
export function sharedRun(a: readonly string[], b: readonly string[]): { from: number; length: number } {
  let best = { from: 0, length: 0 };
  let before: number[] = [];
  a.forEach((word, i) => {
    const here: number[] = [];
    b.forEach((other, j) => {
      if (word !== other) return;
      const length = (before[j - 1] ?? 0) + 1;
      here[j] = length;
      if (length > best.length) best = { from: i - length + 1, length };
    });
    before = here;
  });
  return best;
}
