import type { MessageBlock } from '@xinu/proto';
import { ownWords, sentencesOf } from '../../memory/pass/own-words.ts';
import { UNSPACED } from '../../memory/tombstones.ts';
import { type Span, wordsOf } from '../../store/moved-places.ts';

/** What the owner said in one message or answer. */
export interface Heard {
  /** As it is stored. */
  raw: string;
  /** The same with spaces where other hands wrote, so a place in one is the same place in the other. */
  own: string;
}
export const heardOf = (blocks: readonly MessageBlock[]): Heard => ({
  raw: wordsOf(blocks),
  own: ownWords(blocks),
});

const [LETTERS, WORDS] = [
  new Intl.Segmenter('en', { granularity: 'grapheme' }),
  // It parts Japanese, Chinese and Thai by its dictionaries, whichever language it is made for.
  new Intl.Segmenter('en', { granularity: 'word' }),
];

/** A text as it is compared, and for each sign of it where the letter that it is from begins and ends in the original. */
interface Folded {
  text: string;
  from: number[];
  to: number[];
}
const oneForm = (letter: string): string =>
  letter
    .normalize('NFC')
    .toLowerCase()
    .replace(/[‘’‚‛′´`ʼ＇]/gu, "'")
    .replace(/[“”„‟«»‹›″＂]/gu, '"')
    .replace(/[\p{Pd}−]/gu, '-')
    .replace(/[\s\u200b]+/gu, ' ');
function fold(text: string): Folded {
  const all: string[] = [];
  const [from, to]: [number[], number[]] = [[], []];
  for (const { segment, index } of LETTERS.segment(text)) {
    const end = index + segment.length;
    const one = oneForm(segment);
    if (one === ' ' && all.at(-1) === ' ') {
      to[to.length - 1] = end;
      continue;
    }
    all.push(one);
    for (let i = 0; i < one.length; i++) {
      from.push(index);
      to.push(end);
    }
  }
  return { text: all.join(''), from, to };
}
const folds = new WeakMap<Heard, Folded & { borders: ReadonlySet<number> }>();
function foldOf(h: Heard): Folded & { borders: ReadonlySet<number> } {
  const there = folds.get(h);
  if (there !== undefined) return there;
  const f = fold(h.own);
  const borders = new Set([...WORDS.segment(f.text)].map((w) => w.index).concat(f.text.length));
  const made = { ...f, borders };
  folds.set(h, made);
  return made;
}

const IN_WORD = /[\p{L}\p{N}\p{M}]/u;
const isInWord = (sign: string | undefined): boolean => sign !== undefined && IN_WORD.test(sign);
/** Whether a word can begin there: "avion" does in "l'avion". */
const begins = (text: string, at: number, borders: ReadonlySet<number>): boolean =>
  borders.has(at) || !isInWord(text[at - 1]);
/** Whether a word can end there: "can" does not in "can't". */
const ends = (text: string, at: number, borders: ReadonlySet<number>): boolean =>
  borders.has(at) || !(isInWord(text[at]) || (text[at] === "'" && isInWord(text[at + 1])));

/** What stands at a place, or undefined where a part of it is not the owner's or has gone. */
export function wordsAt({ raw, own }: Heard, { start, end }: Span): string | undefined {
  const words = own.slice(start, end);
  return words.trim() === '' || words !== raw.slice(start, end) ? undefined : words.trim();
}
/** Where these very words stand, whichever way their letters, marks and spaces are written. */
export function placesIn(h: Heard, words: string): Span[] {
  const quote = fold(words).text.trim();
  if (quote === '') return [];
  const { text, from, to, borders } = foldOf(h);
  const found: Span[] = [];
  for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) {
    const end = at + quote.length;
    if (!begins(text, at, borders) || !ends(text, end, borders)) continue;
    const place = { start: from[at] ?? 0, end: to[end - 1] ?? 0 };
    if (wordsAt(h, place) !== undefined) found.push(place);
  }
  return found;
}

const listOf = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/));
/** They only join other words, so nobody has said anything by them, however many there are. */
const FILLERS =
  listOf(`a an the this that these those it its of to in on at by for from with into as and or but if so
  then than is are was were be been am do does did has have had can could will would should shall may might must please
  just only also too very really well um uh ok okay der die das den dem des ein eine einen einem einer eines und oder
  aber wenn dann zu zum zur im am an auf bei von vom mit für aus ist sind war bitte mal doch auch nur el la los las un
  una unos unas de del y o en con por para que es son le les du et ou au aux dans avec pour est sont il lo gli e di da
  の は が を に で と も へ や か 的 了 是 在 和 吗 把 ที่ และ ของ ให้ ครับ ค่ะ`);
/** They say something beside another word, and nothing alone. */
const ALONE =
  listOf(`i me my mine you your yours he him his she her we us our they them their yes no not one some any
  ich mich mir mein meine du dich dir dein er sie wir uns ihr ja nein nicht yo mi mí tú tu sí je moi mon toi oui non
  私 僕 我 你 他 她 ฉัน ผม`);
/** Whether these words are too little to stand for what somebody wants: a letter, or a word that only joins others. */
export function saysNothing(words: string): boolean {
  const all = [...WORDS.segment(fold(words).text)].flatMap((w) => (w.isWordLike === true ? [w.segment] : []));
  const isLetter = (w: string): boolean => /^\p{L}$/u.test(w) && !UNSPACED.test(w);
  const [first = '', ...more] = all;
  return all.every((w) => FILLERS.has(w) || isLetter(w)) || (more.length === 0 && ALONE.has(first));
}

/** "Everything but my calendar" takes the calendar out. */
const ALL_BUT =
  '(?<![\\p{L}\\p{N}])(?:every\\p{L}*|any\\p{L}*|all|no|nobody|nothing|none|nowhere)(?: \\p{L}+){0,3} but(?!\\p{L})';
const NOT = [
  "no|not|never|none|nobody|nothing|nowhere|neither|nor|without|except|excluding|cannot|\\p{L}+n't|dont|wont|cant",
  'nicht|nichts|nie|niemals|niemand\\p{L}*|kein\\p{L}*|ohne|außer|ausser|weder',
  "nunca|nadie|nada|jamás|ning[uú]n\\p{L}*|tampoco|excepto|salvo|sin|ne|n'\\p{L}+|pas|jamais|rien|sans|aucun\\p{L}*|sauf",
  'non|senza|nessun\\p{L}*|niente|tranne|não|sem|nenhum\\p{L}*|ninguém|exceto|niet|geen|nooit|zonder|behalve',
  'inte|ikke|ej|ingen|inget|aldrig|aldri|utan|uten|uden|nie|bez|nigdy|nikt|oprócz|değil|yok|hariç',
  'не|нет|ни|без|никогда|никому|никто|кроме|لا|ليس|بدون|إلا|नहीं|मत|बिना',
].join('|');
/** Scripts that part no words, or build the no into one. */
const NOT_WITHIN =
  'ない|なく|なし|ません|ずに|以外|禁止|不|没|沒|别|勿|无|無|除了|除外|ไม่|อย่า|ห้าม|ยกเว้น|않|못|없|말고|제외|빼고';
const HAS_NO = new RegExp(`(?<![\\p{L}\\p{N}])(?:${NOT})(?![\\p{L}\\p{N}])|${NOT_WITHIN}|${ALL_BUT}`, 'u');
/** Here the sentence turns round, and what was refused before it is not refused behind it. */
const TURNS = /(?<=[\s,])(?:but|however|aber|sondern|pero|sino|mais|però|maar|но)(?=\s)|但是|(?<=[，,])但/giu;
const TAKES_OUT = new RegExp(`${ALL_BUT}$`, 'u');

/** Where the clauses of a text begin and end. A comma ends none: "never touch my mail, my calendar or my files". */
function cutsIn(own: string): number[] {
  const turns = [...own.matchAll(TURNS)].filter(
    (m) => !TAKES_OUT.test(fold(own.slice(0, m.index + m[0].length)).text),
  );
  return [
    ...sentencesOf(own).flatMap((s) => [s.start, s.end]),
    ...[...own.matchAll(/[;；。！？]/gu)].map((m) => m.index + 1),
    ...turns.map((m) => m.index),
  ];
}
const BULLET = /^[ \t]*(?:[-*•–]|\d+[.)])[ \t]/u;
/** Of a line in a list where the line above the list begins, when that one ends with a colon: "Never touch:". */
function headOf(own: string, at: number): number {
  let line = own.lastIndexOf('\n', at - 1) + 1;
  while (line > 0 && BULLET.test(own.slice(line))) line = own.lastIndexOf('\n', line - 2) + 1;
  const head = own.slice(line, at).split('\n', 1)[0] ?? '';
  return head.trimEnd().endsWith(':') ? line : at;
}

/** The words at a place. Where a no stands in the same clause they are the whole of it, so nobody reads the contrary. */
export function readAt(h: Heard, place: Span): { words: string; hasNo?: true } | undefined {
  const words = wordsAt(h, place);
  if (words === undefined) return undefined;
  const cuts = cutsIn(h.own);
  const start = Math.max(0, ...cuts.filter((c) => c <= place.start));
  const end = Math.min(h.own.length, ...cuts.filter((c) => c >= place.end));
  const clause = h.own.slice(headOf(h.own, start), end);
  return HAS_NO.test(fold(clause).text) ? { words: inLine(clause), hasNo: true } : { words: inLine(words) };
}
/** On one line, without signs that nobody sees. */
export const inLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
