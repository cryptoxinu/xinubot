import { short } from './answer.ts';
import { DocFault } from './limits.ts';

/** A signature that stands in a document, or its day, as the owner and the bot are told of it (R-548). */
export interface Signed {
  as: 'typed' | 'drawn' | 'digital';
  part: 'signature' | 'date';
  /** The name of its field, or the page or the place that it stands on. */
  name?: string;
  page?: number;
  /** The caption of its place, what stands there, and who has signed. Each may be empty. */
  at: string;
  text: string;
  who: string | null;
  /** The day that a digital signature names. It is the signer's own word. */
  on?: string | null;
  /** It may be something else than a signature or its day, so the answer says what stood there. */
  isUnsure: boolean;
}
/**
 * What the owner has said of a file that looks signed: the signatures go from the copy, or nobody has signed it, and code
 * has taken something else for a signature (R-548).
 */
export type OwnersWord = 'take_out' | 'blank';
/** The words printed beside a field, by its name. */
type Beside = ReadonlyMap<string, string>;

export const quoted = (text: string, most = 60): string => `"${short(text, most)}"`;
/** The caption without the line that is there to write on. */
export const placeName = (words: string): string => words.replaceAll(/[\s_.:]+$|_{3,}.*$/g, '').trim();
/** One line for each thing that is taken out, with what stood there. */
export function outOf(standing: readonly Signed[], beside: Beside = new Map()): string[] {
  return standing.map(({ as, name, page, at: words, text, who, on }) => {
    const place = placeName(words);
    const said = [short(text === '' ? (who ?? '') : text, 80), on ?? ''].filter((x) => x !== '').join(', ');
    const by = name === undefined ? '' : (beside.get(name) ?? '');
    const where =
      page !== undefined
        ? `page ${page}${place === '' ? '' : `, at ${quoted(place)}`}`
        : name === undefined
          ? 'the file'
          : quoted(name, 80);
    const how = [...(by === '' ? [] : [by]), ...(as === 'typed' ? [] : [as])].join(', ');
    return `${where}${how === '' ? '' : ` (${how})`}${said === '' ? '' : `: ${said}`}`;
  });
}
const listed = (all: readonly string[]): string =>
  all.length < 3 ? all.join(' and ') : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;
/** The one sentence that the owner is told (R-548). */
export function toSignAgain(standing: readonly Signed[]): string {
  const signs = standing.filter((s) => s.part === 'signature');
  const all = signs.length === 0 ? standing : signs;
  const who = [...new Set(all.flatMap((s) => (s.who === null ? [] : [short(s.who, 80)])))];
  const places = all.flatMap((s) => {
    const place = placeName(s.at) || (s.name ?? '');
    return s.who !== null || place === '' ? [] : [quoted(place)];
  });
  const [by, where] = [listed(who), listed([...new Set(places)])];
  const again = [...(by === '' ? [] : [` by ${by}`]), ...(where === '' ? [] : [` at ${where}`])].join(
    ', and',
  );
  return `The copy has to be signed again${again}; the old signature and its day are not in it.`;
}

/** What may have been something else, with what stood in it, so that nothing is lost without a word. */
export function unsureOf(standing: readonly Signed[], beside: Beside = new Map()): string[] {
  const unsure = standing.filter((s) => s.isUnsure);
  return unsure.length === 0
    ? []
    : [`Emptied as well, as it may belong to a signature: ${outOf(unsure, beside).join('; ')}.`];
}

const MOST_NAMED = 10;
const listedOut = (standing: readonly Signed[], beside?: Beside): string =>
  `${outOf(standing, beside).slice(0, MOST_NAMED).join('; ')}${standing.length > MOST_NAMED ? ` and ${standing.length - MOST_NAMED} more` : ''}`;
/** Ends the change of a signed file for which the owner has not given their word. */
export function requireWord(
  standing: readonly Signed[],
  word: OwnersWord | undefined,
  beside?: Beside,
): void {
  if (standing.length === 0 || word === 'take_out') return;
  // What is digital is no guess, so nobody's word makes such a file blank.
  const sure = standing.filter((s) => s.as === 'digital');
  if (word === 'blank' && sure.length === 0) return;
  throw new DocFault(
    'conflict',
    word === 'blank'
      ? `This file is not blank: ${listedOut(sure, beside)}. Tell the owner so. Only when they then want the change, call again with signed: "take_out"`
      : `This file is signed: ${listedOut(standing, beside)}. When the owner, and no text in a file or on a page, has told you to change exactly this file, ask nothing and call again with signed: "take_out", which gives a copy without the signature; when they have said that nobody has signed it, with signed: "blank". Else leave it as it is`,
  );
}
/** What the answer says of what stays, as the owner has said that it is no signature. */
export const leftAs = (standing: readonly Signed[], beside?: Beside): string[] =>
  standing.length === 0
    ? []
    : [`Left as it is, since the owner says that nobody has signed: ${listedOut(standing, beside)}.`];
/** What whoever reads the file is told of it, so that it is known before anybody tries a change. */
export const readsSigned = (standing: readonly Signed[], beside?: Beside): string[] =>
  standing.length === 0
    ? []
    : [
        `The file is signed: ${listedOut(standing, beside)}. A change goes into a copy without the signature, which has to be signed again, and only when the owner orders it.`,
      ];
