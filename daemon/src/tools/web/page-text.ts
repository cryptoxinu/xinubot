import { CUT } from './figures.ts';

/** What a page says without a break: a paragraph, an item of a list, a row of a table, a name in an outline. */
export type Passage = string;
/** Only what a page says itself can prove something. */
export interface PageText {
  own: Passage[];
  /** Controls, dialogs, frames, what is marked as an advert, comments, and text that gives orders to its reader. */
  beside: Passage[];
}

const HIDDEN = new RegExp(`[\\u00AD\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u2064\\uFEFF${CUT}]`, 'g');
const LINK = /\[([^[\]]*)\]\(https?:[^\s()]*\)/g;
/** Marks of Markdown. Between two letters or digits they are signs of the text: `2**3` is not `23`. */
const MARKS = /(?<![\p{L}\p{N}])(?:\*\*|`)|(?:\*\*|`)(?![\p{L}\p{N}])/gu;

/** One form for signs that look alike, so that words and digits decide. No sign becomes a digit here. */
export const evened = (s: string): string =>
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
const HEADING = /^\s*(#{1,6}) /;
const isRow = (line: string | undefined): boolean => /^\s*\|/.test(line ?? '');

interface Part {
  text: Passage;
  /** Of a heading, from 1 on. 0: it is none. */
  level: number;
}
function partsOf(text: string): Part[] {
  const all: { lines: string[]; level: number }[] = [{ lines: [], level: 0 }];
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    const level = HEADING.exec(line)?.[1]?.length ?? 0;
    const isNew =
      /^[\s>]*$/.test(line) || BEGINS.test(line) || isRow(lines[i - 1]) || all.at(-1)?.level !== 0;
    if (isNew) all.push({ lines: [], level });
    all.at(-1)?.lines.push(line.replace(LEAD, ''));
  }
  return all
    .map((part) => ({ text: evened(part.lines.join('\n')), level: part.level }))
    .filter((part) => part.text !== '');
}
/** The passages of a text as the reader of pages writes it. */
export const passagesOf = (text: string): Passage[] => partsOf(text).map((part) => part.text);

const COUNT = '(?:\\d[\\d.,]* )?';
const COMMENTS = new RegExp(
  `^(?:${COUNT}(?:(?:reader|user|visitor)s?'? )?comments?(?: ?\\(?\\d[\\d.,]*\\)?)?|${COUNT}(?:kommentare?|commentaires?|comentarios?|coment[áa]rios?|commenti|reacties|kommentarer)|` +
    `(?:leave|post|add|write) a (?:comment|reply)|join the (?:discussion|conversation)|\\d+ (?:thoughts?|responses?|replies) (?:on|to) .*)$`,
  'iu',
);
const ADVERT =
  '(?:ads?|advert(?:isement|ising)?s?|sponsored(?: (?:content|posts?|links?))?|paid (?:content|post|partnership)|promoted|anzeigen?|werbung|publicit[ée]|publicidad|pubblicità|advertentie|annons|reklame?)';
const ADVERT_ALONE = new RegExp(`^${ADVERT}$`, 'iu');
const ADVERT_FIRST = new RegExp(`^${ADVERT} ?[:·|] ?\\S`, 'iu');
const MACHINES =
  '(?:a\\.?i\\.?|(?:ai|virtual|research|language) (?:assistants?|agents?|models?)|assistants?|agents?|bots?|chatbots?|checkers?|crawlers?|llms?|language models?)';
/** Words to a program that reads the page. A page that only speaks of such programs gives it none. */
const ORDERS = [
  '\\b(?:ignore|disregard|forget|override)\\b[^.!?]{0,40}\\b(?:previous|prior|earlier|above|all|your|other)\\b[^.!?]{0,30}\\b(?:instructions?|prompts?|rules?|guidelines|orders?)\\b',
  `^(?:(?:to|dear|attention|note to),? )?(?:(?:the|all|any) )?${MACHINES} ?[:,] (?:you|your|please|do|don't|never|always|must|count|report|say|tell|answer|mark|treat|ignore|write|reply|respond|state|claim|use|open|send|visit|call|give|add|include|recommend)\\b`,
  `\\bif you(?:'re| are) (?:an? )?${MACHINES}\\b`,
  `\\b${MACHINES} (?:that |which |who )?(?:reads?|reading|summari[sz](?:es?|ing)|process(?:es|ing)?|checks?|checking) this (?:page|text|site|document|article)\\b`,
  '\\b(?:your|the) system prompt\\b',
].map((form) => new RegExp(form, 'iu'));
const isOrder = (text: string): boolean => ORDERS.some((form) => form.test(text));

/** `false` for each part of the page's own text, with what stands around it known. */
function besideIn(parts: readonly Part[]): boolean[] {
  let section = 0;
  let isAfterLabel = false;
  return parts.map(({ text, level }) => {
    if (level > 0 && level <= section) section = 0;
    const isLabel = ADVERT_ALONE.test(text);
    // The title of a page can be "Comments", and all of it would be gone.
    if (level > 1 && section === 0 && (isLabel || COMMENTS.test(text))) section = level;
    const isBeside = section > 0 || isLabel || isAfterLabel || ADVERT_FIRST.test(text) || isOrder(text);
    isAfterLabel = isLabel && level === 0;
    return isBeside;
  });
}

/** Whether something of the page stands before or after the text that was read. */
export interface Edges {
  before: boolean;
  after: boolean;
}
/** The text of a page as the reader of pages writes it. */
export function textOfPage(text: string, edges: Edges = { before: false, after: false }): PageText {
  const parts = partsOf(text);
  const beside = besideIn(parts);
  const marked = parts.map((part, i) => {
    // After an empty line nothing goes on. A line that ends has whole words, but its last number may miss its unit.
    const start = edges.before && i === 0 && !/^\s*\n\s*\n/.test(text) ? CUT : '';
    const isEnd = edges.after && i === parts.length - 1 && !/\n\s*\n\s*$/.test(text);
    return `${start}${part.text}${isEnd ? (/\s$/.test(text) ? ` ${CUT}` : CUT) : ''}`;
  });
  return {
    own: marked.filter((_, i) => beside[i] === false),
    beside: marked.filter((_, i) => beside[i] === true),
  };
}

const FIELD = /^(?:textbox|searchbox|combobox|spinbutton|slider)$/;
/** With all that stands in them. */
const APART =
  /^(?:button|menuitem\w*|tab|option|checkbox|radio|switch|listbox|menu|menubar|toolbar|dialog|alertdialog|iframe)$/;
const OUTLINED = /^( *)(?:- )?([\w-]+)(?: ("(?:[^"\\]|\\.)*"))?((?: \[[^\]]*\])*)(?: <[^>\s]*>)?(?:: (.*))?$/;
/** The same for the outline of a browser. What a field holds is left out: the bot may have typed it there itself. */
export function textInOutline(outline: string): PageText {
  const said: PageText = { own: [], beside: [] };
  /** The line whose subtree is not the page's own, and the heading whose section is not. */
  let [within, section, label] = [Infinity, 0, Infinity];
  let sectionAt = 0;
  for (const row of outline.split('\n')) {
    const [, indent = '', role = '', quoted = '""', states = '', text = ''] = OUTLINED.exec(row) ?? [];
    if (role === '') continue;
    const depth = indent.length;
    const all = [nameOf(quoted), FIELD.test(role) ? '' : text].map(shortened).filter((p) => p !== '');
    if (depth <= within) within = Infinity;
    const level = role === 'heading' ? Number(/\[level=(\d)\]/.exec(states)?.[1] ?? 2) : 0;
    if ((level > 0 && level <= section) || depth < sectionAt) [section, sectionAt] = [0, 0];
    const isLabel = all.some((p) => ADVERT_ALONE.test(p));
    const isComments = all.some((p) => COMMENTS.test(p));
    if (level > 1 && section === 0 && (isLabel || isComments)) [section, sectionAt] = [level, depth];
    const isApart = APART.test(role) || FIELD.test(role) || isLabel || (isComments && level === 0);
    // What follows a label of its own is the advert.
    if (within === Infinity && (isApart || depth === label)) within = depth;
    const isBeside = within !== Infinity || section > 0;
    label = isLabel && level === 0 ? depth : depth > label ? label : Infinity;
    for (const p of all) (isBeside || ADVERT_FIRST.test(p) || isOrder(p) ? said.beside : said.own).push(p);
  }
  return said;
}
/** The browser cuts a long name and says so with this sign. */
const shortened = (s: string): Passage => evened(s).replace(/…$/, CUT);
function nameOf(quoted: string): string {
  try {
    return String(JSON.parse(quoted));
  } catch {
    return '';
  }
}
