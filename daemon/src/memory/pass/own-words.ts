import type { MessageBlock } from '@xinu/proto';

/** Quoted at least so long, words are of somebody else; shorter ones are names and terms. */
const LONG_QUOTE_WORDS = 12;
/** Where a mail begins that was forwarded in what somebody typed. */
export const FORWARDED =
  /^[ \t]*(?:-{2,} ?(?:forwarded message|original message|weitergeleitete nachricht|mensaje reenviado)\b.*|begin forwarded message:.*|on .{6,120}(?:\n.{0,120})? wrote:|(?:from|von|de): .+\n(?:.*\n){0,3}?(?:sent|date|to|subject|gesendet|datum|an|betreff|enviado|para|asunto): .+)/imu;

const blanked = (text: string, start: number, end: number): string =>
  text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end);
const without = (text: string, what: RegExp): string => text.replace(what, (m) => m.replace(/[^\n]/g, ' '));

/**
 * What the owner typed or spoke in a message, with spaces where other hands wrote: what was pasted or quoted, code,
 * mail that was forwarded; and where something is in the vault, or was put back out of it, which is no less a secret. So a place in it is the same place in the texts of the message, joined by line ends.
 */
export function ownWords(blocks: readonly MessageBlock[]): string {
  return blocks
    .flatMap((b) => {
      if (b.type !== 'text') return [];
      // Text without a mark counts as pasted.
      const own = b.inputKind === 'typed' || b.inputKind === 'spoken';
      if (!own) return [blanked(b.text, 0, b.text.length)];
      let text = b.text;
      for (const r of b.ranges ?? []) text = blanked(text, r.start, r.end);
      const forwarded = FORWARDED.exec(text);
      if (forwarded !== null) text = blanked(text, forwarded.index, text.length);
      text = without(text, /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[^\n]*$|(?![\s\S]))/gmu);
      text = without(text, /^[ \t]*>.*$/gmu);
      return [
        text.replace(/[“„"«]([^“”„"«»]*)[”"»]/gu, (m, inside: string) =>
          inside.trim().split(/\s+/).length >= LONG_QUOTE_WORDS ? m.replace(/[^\n]/g, ' ') : m,
        ),
      ];
    })
    .join('\n');
}

export interface Sentence {
  text: string;
  start: number;
  end: number;
}
/** The sentences of a text with their places. A point inside a number, an address or a short form ends none. */
export function sentencesOf(text: string): Sentence[] {
  const out: Sentence[] = [];
  let from = 0;
  const add = (to: number): void => {
    const part = text.slice(from, to);
    const words = part.trim();
    if (words !== '') {
      const start = from + part.indexOf(words);
      out.push({ text: words, start, end: start + words.length });
    }
    from = to;
  };
  for (const m of text.matchAll(/[.!?…]+["'”’)]*(?=\s)|\n+/gu)) {
    const before = text.slice(from, m.index);
    if (
      m[0].startsWith('.') &&
      /(?:^|\s)(?:\p{Lu}|dr|mr|mrs|ms|st|no|nr|e\.g|i\.e|vs|approx|etc)$/iu.test(before)
    )
      continue;
    add(m.index + m[0].length);
  }
  add(text.length);
  return out;
}

const NEXT = [
  'but|because|although|though|while|whereas|so|and|und|aber|pero|mais',
  // "I was there until May now I work here": the time of the one is not that of the other.
  '(?:now|then|before that|after that)\\s+(?:i|we|he|she|it|they|my|our)',
].join('|');
const BEFORE_NEXT = new RegExp(`\\s(?=(?:${NEXT})\\s)`, 'giu');
/** At the start of a clause: the signs before it and the word that joins it to the one before. */
export const NEXT_WORD =
  /^[^\p{L}\p{N}]*(?:(?:but|because|although|though|while|whereas|so|and|und|aber|pero|mais)\s+)?/iu;
/** Before "after I lived there" and "then they took me on", and not before "after March 2024". */
const BEFORE_WHEN =
  /\s(?=(?:after|before|when|where|once|then|nachdem|bevor|als|wo|dann)\s+(?!\d|(?:\p{L}+\s+)?\d{4}))/giu;
/** The clauses of a sentence, with their places in it. */
export const clausesOf = (sentence: string): Place[] => cutAt(sentence, [BEFORE_NEXT]);
/** The same for what a time is said of: "to Lisbon after I lived in Porto until March". */
export const timesOf = (sentence: string): Place[] => cutAt(sentence, [BEFORE_NEXT, BEFORE_WHEN]);
interface Place {
  start: number;
  end: number;
}
function cutAt(sentence: string, before: readonly RegExp[]): Place[] {
  const ends = [
    ...[...sentence.matchAll(/[;:,–—](?=\s|$)|\s-\s/gu)].map((m) => m.index + m[0].length),
    ...before.flatMap((b) => [...sentence.matchAll(b)].map((m) => m.index)),
    sentence.length,
  ].sort((a, b) => a - b);
  let start = 0;
  return ends.flatMap((end) => {
    const part = { start, end };
    start = end;
    return sentence.slice(part.start, end).trim() === '' ? [] : [part];
  });
}

const ACKNOWLEDGEMENTS = new Set(
  `ok okay k yes yep yeah yup sure no nope nah thanks thank you thx ty great good perfect nice cool fine done got it
  sounds right correct exactly agreed alright please go ahead do that awesome lovely wonderful super excellent bye
  hello hi hey morning evening night cheers np problem si sí vale gracias danke ja nein`.split(/\s+/),
);
/** At most four words, each of which only says yes, no, thanks or hello. */
export function isAcknowledgement(text: string): boolean {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length <= 4 && words.every((w) => ACKNOWLEDGEMENTS.has(w));
}

/** Names of several words say nothing of what they are made of: "Beta Bank" is no account. The first word of a line may only begin it. */
export const withoutNames = (text: string): string =>
  text.replace(/(?<=\p{L}[^\n]*[ ])\p{Lu}[\p{L}\p{N}'’&-]*(?: \p{Lu}[\p{L}\p{N}'’&-]*)+/gu, ' ');
