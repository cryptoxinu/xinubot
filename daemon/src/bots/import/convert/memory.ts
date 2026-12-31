/** One thing that stands in a file of memory, with its place in it. */
export interface Part {
  text: string;
  start: number;
  end: number;
  /** The day that it names in front. */
  day?: string;
}

const SEPARATOR = /^\s*(?:§+|-{3,}|\*{3,}|_{3,}|={3,}|~{3,})\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const ITEM = /^(\s*)(?:[-*+•]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/;
const FENCE = /^\s*(```|~~~)/;
const DAY = /^[[(]?(\d{4}-\d{2}-\d{2})(?:[T ][\d:]+Z?)?[\])]?\s*(?:[:|–—-]\s*)?/;
/** Words over a list that say nothing of what stands in it. */
const PLAIN =
  /^(?:(?:core|long[- ]term|my|the|other|general|key|important|user|owner|about|known|personal|current|more)\s+)*(?:memory|memories|notes?|facts?|things?|preferences?|profile|context|info(?:rmation)?|details?|misc(?:ellaneous)?|user|owner|human|learned|remember(?:ed)?|durable facts|to remember|you|me|the user|basics)(?:\s+(?:about|on|of)\s+.*)?$/i;

const plainText = (line: string): string =>
  line
    .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/(?<![\p{L}\p{N}`*])([*_])(?=\S)([^*_`]+?)(?<=\S)\1(?![\p{L}\p{N}`*])/gu, '$2')
    .trim();

interface Open extends Part {
  indent: number;
  isItem: boolean;
}

const longer = (o: Open | null, more: string, end: number): Open | null =>
  o === null ? null : { ...o, text: `${o.text}${more}`, end };

/**
 * The things in a file of memory: each item of a list, each paragraph and each block of code, cut at headings, blank
 * lines and lines that hold only a separator. What a heading or the line above a list says stands in front, so that a
 * line still says what it is about. `eachLine`: the text was pasted, and every line of it is a thing of its own.
 */
export function partsOf(text: string, o: { eachLine?: boolean } = {}): Part[] {
  const lines = text.split('\n');
  const front = /^\uFEFF?---\s*$/.test(lines[0] ?? '')
    ? lines.findIndex((l, n) => n > 0 && /^---\s*$/.test(l))
    : -1;
  const parts: Part[] = [];
  let heading = '';
  let over: { indent: number; text: string }[] = [];
  let open: Open | null = null;
  let isCode = false;
  let at = 0;
  const close = (): void => {
    if (open !== null) {
      const { indent, isItem, ...part } = open;
      const said = plainText(part.text.replace(/^\uFEFF/, ''));
      if (isItem) over = [...over.filter((o) => o.indent < indent), { indent, text: said }];
      if (/[\p{L}\p{N}]/u.test(said) && !/^[^:]{1,60}:$/.test(said)) {
        const above = isItem
          ? over.filter((o) => o.indent < indent && o.text.endsWith(':')).at(-1)
          : undefined;
        const day = DAY.exec(said)?.[1];
        const bare = day === undefined ? said : said.replace(DAY, '');
        const named = above?.text ?? (heading === '' ? '' : `${heading}:`);
        const whole = named === '' || bare === '' ? bare : `${named} ${bare}`;
        if (whole !== '') parts.push({ ...part, text: whole, ...(day === undefined ? {} : { day }) });
      }
    }
    open = null;
  };
  for (const [n, line] of lines.entries()) {
    const start = at;
    const end = at + line.length;
    at = end + 1;
    if (n <= front) continue;
    if (isCode) {
      open = longer(open, `\n${line}`, end);
      if (FENCE.test(line)) {
        isCode = false;
        if (open?.isItem !== true) close();
      }
      continue;
    }
    if (FENCE.test(line)) {
      isCode = true;
      open =
        open === null ? { text: line, start, end, indent: 0, isItem: false } : longer(open, `\n${line}`, end);
      continue;
    }
    const head = HEADING.exec(line);
    if (head !== null) {
      close();
      over = [];
      const said = plainText(head[2] ?? '').replace(/:$/, '');
      heading = head[1] === '#' || PLAIN.test(said) ? '' : said;
      continue;
    }
    if (line.trim() === '' || SEPARATOR.test(line)) {
      close();
      if (SEPARATOR.test(line)) over = [];
      continue;
    }
    const item = ITEM.exec(line);
    if (item !== null) {
      close();
      const indent = (item[1] ?? '').replaceAll('\t', '    ').length + 1;
      open = { text: item[2] ?? '', start, end, indent, isItem: true };
      continue;
    }
    if (o.eachLine === true) close();
    if (open === null) {
      open = { text: line.trim(), start, end, indent: 0, isItem: false };
      // A line that ends with a colon says what the list below it is about.
      if (/^[^:]{1,60}:$/.test(line.trim())) over = [{ indent: 0, text: plainText(line) }];
    } else open = longer(open, ` ${line.trim()}`, end);
  }
  close();
  return parts;
}

/** Whole paragraphs in order, as many as fit, and the rest. */
export function fitting(text: string, most: number): { fits: string; rest: string } {
  const paragraphs = text.trim().split(/\n{2,}/);
  let size = 0;
  let n = 0;
  for (; n < paragraphs.length; n++) {
    const next = [...(paragraphs[n] ?? '')].length + (n === 0 ? 0 : 2);
    if (size + next > most) break;
    size += next;
  }
  return { fits: paragraphs.slice(0, n).join('\n\n'), rest: paragraphs.slice(n).join('\n\n') };
}
/**
 * Characters that nobody sees, or that turn a line around. The joiner between two pictures makes one picture of them, and
 * the mark at the start of a file says how it is written.
 */
const ODD =
  /(?<!\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)\u200D|\u200D(?!\p{Extended_Pictographic})|(?![\t\n\r])\p{Cc}|\u034F|\u17B4|\u17B5|[\u00AD\u061C\u115F\u1160\u180E\u200B\u200C\u200E\u200F\u202A-\u202E\u2028\u2029\u2060-\u206F\u2800\u3164\uFFA0\uFFF9-\uFFFB\u{1D173}-\u{1D17A}\u{E0000}-\u{E0FFF}]|(?<=[^])\uFEFF/u;
// Only the presentation selector directly on a picture or inside a keycap belongs to the emoji.
const SELECTORS = /[\uFE00-\uFE0E]|(?<!\p{Extended_Pictographic})(?!(?<=[0-9#*])\uFE0F\u20E3)\uFE0F/u;
export const hasOddCharacters = (text: string): boolean => ODD.test(text) || SELECTORS.test(text);
/** Name the selectors on the list even when the reader cannot draw them. Keep the proposal itself verbatim. */
export function selectorNotes(text: string): string[] {
  const counts = new Map<string, number>();
  for (const [c] of text.matchAll(new RegExp(SELECTORS, 'gu'))) counts.set(c, (counts.get(c) ?? 0) + 1);
  if (counts.size === 0) return [];
  const marks = [...counts].map(([c, n]) => 'U+' + c.charCodeAt(0).toString(16).toUpperCase() + ' × ' + n);
  return ['Hidden characters: ' + marks.join(', ')];
}
/** Such a text as somebody would read it. */
export const withoutOdd = (text: string): string =>
  text.replace(new RegExp(SELECTORS, 'gu'), '').replace(new RegExp(ODD, 'gu'), '');
/** What the report and the list say of a text with such characters. The app shows a sign in the place of each. */
export const ODD_NOTE =
  'it holds characters that nobody sees or that turn the line around; read it with care';
