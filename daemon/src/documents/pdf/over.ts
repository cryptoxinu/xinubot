import type { Annotation, Any } from './fields.ts';
import { type Look, share } from './by-hand.ts';
import { type Verdict, captionOf, isEnd, judge, marksIn, personAt } from '../signing.ts';
import type { Rect } from './marks.ts';
import type { Ground } from './near.ts';
import {
  type OwnersPart,
  type OwnersPlace,
  dayAskedIn,
  isInvitation,
  isOnlyDay,
  placeUnder,
  signPlace,
  signsWith,
} from './owners-fields.ts';

/** A signature, or its day, that somebody has drawn, stamped or typed over a page (R-548). It can be taken out. */
export interface DrawnOver {
  page: number;
  subtype: string;
  rect: number[];
  part: OwnersPart;
  /** The caption of the place, and what was typed, or what the stamp says. Both may be empty. */
  at: string;
  text: string;
  /** It may be another day than that of a signature. */
  isUnsure: boolean;
  /** Nobody can tell what it is, as at no place for a signature. It stays, and the owner is told of it. */
  isFree: boolean;
}

/** Kinds that draw or stamp by hand. Wherever they stand they may be a signature, from this size on, in points. */
const BY_HAND = ['Ink', 'Stamp'];
const [WIDE, HIGH] = [12, 6];
/** What is laid over a page for another reason than to write on it. */
const OTHER = [
  ...['Widget', 'Popup', 'Link', 'Text', 'Highlight', 'Underline', 'StrikeOut', 'Squiggly', 'Caret'],
  ...['Square', 'Circle', 'Line', 'Redact', 'FileAttachment', 'TrapNet', 'PrinterMark', 'Watermark'],
];
/** A drawing further above or below its caption may belong to something else, in points. */
const HIGHEST = 30;
/** What a stamp of an office says of a paper. */
const OF_OFFICE =
  /(?<!\p{L})(paid|received|approved|not approved|void|copy|final|draft|confidential|expired|completed|bezahlt|eingegangen|erhalten|erledigt|kopie|entwurf|genehmigt|pagado|recibido|copia|pay[e\u00e9]|re[c\u00e7]u|copie)(?!\p{L})/iu;
/** What programs call a stamp that says nothing. */
const NO_WORDS = /^(stamp|image|custom|picture|annot\p{L}*|bild|stempel|imagen|appearance)$/iu;

/** The words of a stamp or a drawing: its own remark, or what its look says. */
const wordsOf = (a: Annotation, look: Look | undefined): string =>
  (a.contentsObj?.str.trim() ?? '') || (look?.text ?? '');
/** The words in the name that a program gives to a stamp, as `SBReceived`. */
const inName = (text: string): string => text.replace(/^SB/, '').replaceAll(/(\p{Ll})(?=\p{Lu})/gu, '$1 ');
/** Whether an office says so of a paper, as `Received`. Such a stamp is no signature, also where it lies on one. */
export const isOfOffice = (text: string): boolean => OF_OFFICE.test(inName(text));
/** Whether they say what it is, as `PAID` does. A name, or words about a signature, do not. */
export function hasOwnWords(text: string): boolean {
  const words = inName(text);
  if (isOfOffice(text)) return true;
  const isPerson = signsWith(words) !== null;
  return /\p{L}{3}/u.test(words) && !NO_WORDS.test(words) && signPlace(words, true) === null && !isPerson;
}

export function drawnOver(o: {
  page: number;
  items: readonly Any[];
  over: readonly Annotation[];
  owners: ReadonlyMap<string, OwnersPlace>;
  looks: ReadonlyMap<string, Look>;
  ground: Ground;
}): DrawnOver[] {
  const { page, items, over, owners, looks, ground } = o;
  const widgets = over.filter((a) => a.subtype === 'Widget');
  return over.flatMap((a): DrawnOver[] => {
    const { subtype, rect } = a;
    if (OTHER.includes(subtype)) return [];
    const look = looks.get(a.id ?? '');
    const text = wordsOf(a, look);
    const isTyped = subtype === 'FreeText';
    if (isTyped && (isInvitation(text) || (text === '' && look?.isDrawn !== true))) return [];
    // A line below some words, or a frame around them.
    if (look !== undefined && !look.isDrawn && text === '') return [];
    const field = widgets.find((w) => share(rect, w.rect) > 0.3);
    // Many fields for a signature are known by their name alone.
    const place = owners.get(field?.fieldName ?? '') ?? placeUnder(rect, items, widgets);
    const found = { page, subtype, rect, text };
    const signs = { ...found, part: 'signature' as const, isUnsure: false };
    const is = text === '' ? null : typedIs(text, place?.at ?? '');
    if (subtype === 'Stamp' && is?.isMark !== true && isOfOffice(text)) return [];
    if (is !== null && (is.isMark || place?.part === 'signature' || (place !== undefined && is.who !== null)))
      return [{ ...signs, at: place?.at ?? '', isFree: is.verdict !== 'signed' }];
    if (place !== undefined) {
      const { part, at, isUnsure } = place;
      // Words at a place for a signature that name nobody are what a stamp says, or what somebody has noted there.
      if (part === 'signature' && text !== '' && (isTyped || hasOwnWords(text))) return [];
      return [{ ...found, part, at, isUnsure, isFree: false }];
    }
    const caption = ground.nextTo(rect as unknown as Rect);
    if (isTyped && isOnlyDay(text) && (caption === null || dayAskedIn(caption) !== null))
      return [{ ...found, part: 'date', at: caption ?? '', isUnsure: true, isFree: false }];
    if (isTyped || field !== undefined) return [];
    const near = ground.at(rect as unknown as Rect);
    if (near !== null) return [{ ...signs, at: near.at, isFree: !near.isSure || near.high > HIGHEST }];
    const [left = 0, bottom = 0, right = 0, top = 0] = rect;
    const isSmall = right - left < WIDE || top - bottom < HIGH;
    if (!BY_HAND.includes(subtype) || isSmall) return [];
    if (hasOwnWords(text) || (caption !== null && !isEnd(caption))) return [];
    return [{ ...signs, at: caption ?? '', isFree: true }];
  });
}
/** What a text over a page, or in a field, says of who has signed. `isMark`: it says so wherever it stands. */
export function typedIs(
  text: string,
  at: string,
): { verdict: Exclude<Verdict, null>; isMark: boolean; who: string | null } | null {
  const [mark, ...more] = marksIn(text);
  if (mark !== undefined) {
    const others = (text.slice(0, mark.from) + text.slice(mark.day?.to ?? mark.to)).replaceAll(
      /[^\p{L}\d]/gu,
      '',
    );
    // What stands beside it in the same field would go with it.
    const kind = captionOf(at, true);
    const isWhole = more.length === 0 && (others === '' || kind !== null);
    // `Signed by Ana Example` is a remark elsewhere, and in the field for it a signature.
    const isSure = mark.is === 'signed' || (kind === 'sure' && mark.who?.includes(' ') === true);
    return { verdict: isWhole && isSure ? 'signed' : 'cannot tell', isMark: true, who: mark.who };
  }
  const verdict = judge(text, captionOf(at, true) ?? 'weak', 'field');
  return verdict === null ? null : { verdict, isMark: false, who: personAt(text)?.who ?? null };
}
