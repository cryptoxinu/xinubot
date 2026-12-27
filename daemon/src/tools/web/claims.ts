/** Whether a quote or a number stands in the text of a page. Code compares; nobody judges what a sentence means. */

/** What a page says without a break: a paragraph, an item of a list, a row of a table, a name in an outline. */
export type Passage = string;

const HIDDEN = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const LINK = /\[([^[\]]*)\]\(https?:[^\s()]*\)/g;
/** Marks of Markdown. Between two letters or digits they are signs of the text: `2**3` is not `23`. */
const MARKS = /(?<![\p{L}\p{N}])(?:\*\*|`)|(?:\*\*|`)(?![\p{L}\p{N}])/gu;

/** One form for signs that look alike, so that words and digits decide. No sign becomes a digit here. */
const evened = (s: string): string =>
  s
    .normalize('NFC')
    .replace(HIDDEN, '')
    .replace(LINK, '$1')
    .replace(MARKS, '')
    .replace(/[‘’‚‛′ʼ]/g, "'")
    .replace(/[“”„‟«»″]/g, '"')
    .replace(/[—―]/g, ' - ')
    .replace(/[‐‑‒–−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();

/** An item, a heading, a row or a fence begins a passage without an empty line before it. */
const BEGINS = /^\s*(?:> ?)*(?:[-*+] |\d{1,3}\. |#{1,6} |\||```)/;
const LEAD = /^\s*(?:> ?)*(?:(?:[-*+]|\d{1,3}\.|#{1,6}) |```\w*)?/;
const isRow = (line: string | undefined): boolean => /^\s*\|/.test(line ?? '');

/** The passages of a text as the reader of pages writes it. */
export function passagesOf(text: string): Passage[] {
  const all: string[][] = [[]];
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    if (/^[\s>]*$/.test(line) || BEGINS.test(line) || isRow(lines[i - 1])) all.push([]);
    all.at(-1)?.push(line.replace(LEAD, ''));
  }
  return all.map((part) => evened(part.join('\n'))).filter((p) => p !== '');
}

const FIELD = /^(?:textbox|searchbox|combobox|spinbutton|slider)$/;
const OUTLINED =
  /^ *(?:- )?([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?(?: \[[^\]]*\])*(?: <[^>\s]*>)?(?:: (.*))?$/;
/** The same for the outline of a browser. What stands in a field is left out: the bot may have typed it there itself. */
export const passagesInOutline = (outline: string): Passage[] =>
  outline.split('\n').flatMap((row) => {
    const [, role = '', name = '""', text = ''] = OUTLINED.exec(row) ?? [];
    return [unquoted(name), FIELD.test(role) ? '' : text].map(evened).filter((p) => p !== '');
  });
function unquoted(name: string): string {
  try {
    return String(JSON.parse(name));
  } catch {
    return '';
  }
}

/** A number as it stands in a passage. */
interface Figure {
  /** With its sign, its currency and its unit. */
  start: number;
  end: number;
  /** Without what only groups its digits. */
  value: string;
  money: string;
  unit: string;
  /** Of a span, a time, a fraction, a name or a limit: alone it says something else. */
  isPart: boolean;
}

/** Scripts that put no space between words: there a quote or a number may begin and end anywhere. */
const UNSPACED =
  '[\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}]';

const CODES = 'USD|EUR|GBP|CHF|JPY|CAD|AUD';
/** Words that make another number of the digits before them. */
const SCALES =
  '%|‰|per ?cent\\b|percentage points?\\b|prozent\\b|hundred\\b|thousand\\b|tausend\\b|millions?\\b|millionen\\b|' +
  'billions?\\b|billionen\\b|trillions?\\b|milliarden?\\b|mio\\b|mrd\\b|mln\\b|mn\\b|bn\\b|tn\\b|[百千万萬亿億兆]';
const FIGURE = new RegExp(
  [
    `(?<!(?!${UNSPACED})[\\p{L}\\p{N}])(?<!\\d[.,'])`,
    '(?<sign>(?<!\\d )[-+])?',
    `(?<money>(?:\\p{L}{0,3}\\p{Sc}|${CODES}) ?)?`,
    '(?<inner>(?<=\\p{Sc} ?)-)?',
    "(?<digits>\\d{1,3}(?: \\d{3})+(?:[.,]\\d+)?(?!\\d)|\\d+(?:[.,']\\d+)*|\\.\\d+)",
    `(?<unit> ?(?:${SCALES}|°\\p{L}?|(?:\\p{Sc}|(?:${CODES})\\b)(?! ?\\d))|(?:(?!${UNSPACED})[\\p{L}\\p{No}]){1,12})?`,
  ].join(''),
  'giu',
);
const GROUPED = /^\d{1,3}([, '])\d{3}(?:\1\d{3})*(?:\.\d+)?$/;
const ONE_NAME: Readonly<Record<string, string>> = {
  ...{ percent: '%', 'per cent': '%', prozent: '%', k: 'thousand', tausend: 'thousand' },
  ...{ millions: 'million', millionen: 'million', mio: 'million', mln: 'million', mn: 'million' },
  ...{ billions: 'billion', bn: 'billion', trillions: 'trillion', tn: 'trillion' },
  // Not the same as the English words that look like them.
  ...{ milliarde: 'milliarden', mrd: 'milliarden' },
};
const SCALE =
  /^(?:%|‰|percentage points?|hundred|thousand|million|billion|trillion|milliarden|billionen|[百千万萬亿億兆])$/;
const unitOf = (said: string, isMoney: boolean): string => {
  const small = said.toLowerCase();
  if (isMoney && /^[mb]$/.test(small)) return small === 'm' ? 'million' : 'billion';
  // Of a short one the size of the letters counts: 5 mb and 5 MB are two things.
  return ONE_NAME[small] ?? (small.length > 3 ? small : said);
};

/** The digits before or after belong to the same number, or say how it is meant. */
const LED = /(?:[\p{L}\p{N}%]-|\d ?[-*^×]{1,2} ?|\d[:/]|[<>≤≥±~≈] ?)$/u;
const FOLLOWED = /^(?: ?[-*^×]{1,2} ?\p{Sc}?\d|[:/]\d)/u;
const isLed = (before: string): boolean => LED.test(before.slice(-5));
const isFollowed = (after: string): boolean => FOLLOWED.test(after.slice(0, 6));

function figuresIn(p: Passage): Figure[] {
  return [...p.matchAll(FIGURE)].map((m) => {
    const { sign = '', money = '', inner = '', digits = '', unit = '' } = m.groups ?? {};
    const [start, end] = [m.index, m.index + m[0].length];
    const said = unit.trim();
    const after = new RegExp(`^(?:\\p{Sc}|${CODES})$`, 'iu').test(said) ? said : '';
    const its = (money.trim() || after).toUpperCase();
    const plain = GROUPED.test(digits) ? digits.replace(/[, ']/g, '') : digits;
    return {
      ...{ start, end, money: its },
      value: `${sign === '-' || inner === '-' ? '-' : ''}${plain}`,
      unit: after === '' ? unitOf(said, its !== '') : '',
      isPart: isLed(p.slice(0, start)) || isFollowed(p.slice(end)),
    };
  });
}

const FIRST = new RegExp(`^(?!${UNSPACED})[\\p{L}\\p{N}\\p{M}]`, 'u');
const LAST = new RegExp(`(?!${UNSPACED})[\\p{L}\\p{N}\\p{M}]$`, 'u');

/** Whether a word goes on from one text into the next. `sugar` is not what a page says of `sugar-free`, nor `can` of `can't`. */
function goesOn(before: string, b: string): boolean {
  const a = before.slice(-3);
  return (
    (LAST.test(a) && (FIRST.test(b) || /^(?:'\p{L}|-[\p{L}\p{N}])/u.test(b))) ||
    (/[\p{L}\p{N}]-$/u.test(a) && FIRST.test(b))
  );
}

/** Whether these ends cut a word or a number in two, so that something else is quoted than stands there. */
function cuts(p: Passage, from: number, to: number, figures: readonly Figure[]): boolean {
  if (goesOn(p.slice(0, from), p.slice(from, to)) || goesOn(p.slice(from, to), p.slice(to))) return true;
  return figures.some((f) => {
    const isIn = f.start >= from && f.end <= to;
    if (!isIn) return f.start < to && f.end > from;
    return (
      (f.start === from && isLed(p.slice(0, from))) ||
      (f.end === to && isFollowed(p.slice(to)))
    );
  });
}

export interface Spot {
  passage: Passage;
  from: number;
  to: number;
}
/** Where this quote stands, whole and in one passage. */
export function quoteIn(passages: readonly Passage[], quote: string): Spot | null {
  const [only, ...more] = passagesOf(quote);
  const words = only?.replace(/^"(.*)"$/, '$1') ?? '';
  if (words === '' || more.length > 0) return null;
  for (const passage of passages) {
    let figures: Figure[] | undefined;
    for (let from = passage.indexOf(words); from >= 0; from = passage.indexOf(words, from + words.length)) {
      const to = from + words.length;
      figures ??= figuresIn(passage);
      if (!cuts(passage, from, to, figures)) return { passage, from, to };
    }
  }
  return null;
}

/** `not_one`: it is no single number. `as_part`: its digits stand there, with another sign or unit or inside a span. */
export type NumberFound = Spot | 'not_one' | 'as_part' | 'absent';
/** Where this number stands as a number of its own, with the words that it is given with: `900 g`, `about 40`. */
export function numberIn(passages: readonly Passage[], number: string): NumberFound {
  const text = evened(number);
  const [want, ...more] = figuresIn(text);
  if (want === undefined || more.length > 0) return 'not_one';
  const [before, after] = [text.slice(0, want.start).trim(), text.slice(want.end).trim()];
  let isNear = false;
  for (const passage of passages)
    for (const f of figuresIn(passage)) {
      if (f.value.replace('-', '') !== want.value.replace('-', '')) continue;
      isNear = true;
      const isSame =
        f.value === want.value && f.money === want.money && f.unit === want.unit && f.isPart === want.isPart;
      const [left, right] = [passage.slice(0, f.start).trimEnd(), passage.slice(f.end).trimStart()];
      if (!isSame || !left.endsWith(before) || !right.startsWith(after)) continue;
      const isCut =
        goesOn(left.slice(0, left.length - before.length), before) || goesOn(after, right.slice(after.length));
      if (!isCut) return { passage, from: f.start, to: f.end };
    }
  return isNear ? 'as_part' : 'absent';
}

/** The first number of a claim that its proof does not have, as the claim writes it. */
export function unprovedNumber(claim: string, proof: string): string | null {
  const text = evened(claim);
  const has = figuresIn(evened(proof));
  const scale = (f: Figure): string => (SCALE.test(f.unit) ? f.unit : '');
  const isIn = (x: Figure): boolean =>
    has.some(
      (y) =>
        x.value === y.value &&
        scale(x) === scale(y) &&
        (x.money === y.money || x.money === '' || y.money === ''),
    );
  const f = figuresIn(text).find((x) => !isIn(x));
  return f === undefined ? null : text.slice(f.start, f.end);
}

const AROUND = 120;
const whole = (s: string): string => s.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
/** What stands around it, on one line, so that a "not" just before it is seen. A long quote is there with its two ends. */
export function around({ passage, from, to }: Spot): string {
  const [a, b] = [Math.max(0, from - AROUND), Math.min(passage.length, to + AROUND)];
  const middle = to - from > AROUND ? [from + AROUND / 2, to - AROUND / 2] : [];
  const text = [a, ...middle, b].reduce<string[]>(
    (all, at, i, places) => (i % 2 === 0 ? [...all, whole(passage.slice(at, places[i + 1]))] : all),
    [],
  );
  return `${a > 0 ? '…' : ''}${text.join(' … ')}${b < passage.length ? '…' : ''}`;
}
