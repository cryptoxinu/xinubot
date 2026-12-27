/** What code knows of a number by its digits alone, before anybody is asked about it. */

/** Codes of the North American plan that are not in the United States. A look-up says the country as well. */
const ELSEWHERE = new Set(
  // Canada.
  (
    '204 226 236 249 250 257 263 289 306 343 354 365 367 368 382 387 403 416 418 428 431 437 438 450 460 468 474 506 ' +
    '514 519 537 548 568 579 581 584 587 600 604 613 622 633 639 644 647 655 672 677 683 688 705 709 742 753 778 780 ' +
    '782 807 819 825 851 867 873 879 902 905 942 ' +
    // The Caribbean and Bermuda.
    '242 246 264 268 284 345 441 473 649 658 664 721 758 767 784 809 829 849 868 869 876'
  ).split(' '),
);
/** The called side pays: 800, 833, 844 and the others, with those that are kept for later. */
const TOLL_FREE = /^8(?:00|22|33|44|55|66|77|88)$/;
/** Numbers that follow a person, or belong to no place. */
const NO_PLACE = /^(?:5(?:00|2[1-9]|33|44|66|77|88)|700|710)$/;
/** 211, 311, 411, 911 and the rest are services, and 988 is a line for people in need. */
const SERVICE = /^(?:[2-9]11|988)$/;

/** `+1` and ten digits, or null when it is no such number. */
export function plainNumber(said: string): string | null {
  const text = said.trim();
  if (!/^\+?[\d\s().\-–/·]+$/u.test(text)) return null;
  const digits = text.replace(/\D/g, '');
  if (text.startsWith('+') && !digits.startsWith('1')) return null;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits.length === 10 && !text.startsWith('+') ? `+1${digits}` : null;
}

/** Why this number is never dialled, in words for the owner; null: its digits forbid nothing. */
export function forbidden(said: string): string | null {
  const digits = said.replace(/\D/g, '');
  if (SERVICE.test(digits) || /^(?:112|999|000|110|118|119)$/.test(digits))
    return 'this is an emergency or service number';
  const number = plainNumber(said);
  if (number === null) return 'this is no whole number in the United States';
  const [area, office] = [number.slice(2, 5), number.slice(5, 8)];
  if (SERVICE.test(area) || SERVICE.test(office)) return 'this is an emergency or service number';
  if (!/^[2-9]\d\d$/.test(area) || !/^[2-9]\d\d$/.test(office)) return 'there is no such number';
  if (TOLL_FREE.test(area)) return 'the called side pays for calls to this number';
  if (area === '900' || office === '976') return 'this is a premium number';
  if (NO_PLACE.test(area)) return 'this number belongs to no place';
  if (ELSEWHERE.has(area)) return 'this number is not in the United States';
  return null;
}

/** As people write it. Code says and shows it in this form. */
export const inWriting = (number: string): string =>
  `(${number.slice(2, 5)}) ${number.slice(5, 8)}-${number.slice(8)}`;

/** Whether the number stands in this text, however it is written there, and not as a part of a longer one. */
export function standsIn(text: string, number: string): boolean {
  const found = text.match(/(?<![\d+])\+?\d(?:[\s().\-–/·]{0,3}\d){9,10}(?!\d)/gu) ?? [];
  return found.some((x) => plainNumber(x) === number);
}
