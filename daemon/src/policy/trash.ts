/** What a Trash is called: on a Mac, on another disk, at Google and Microsoft, in a mailbox, in the languages that we read. */
const NAME =
  /^(?:\.?trash(?:es|ed)?|\.trash-\d+|\$?recycle\.?bin|recycle bin|recycled|(?:rubbish|waste)(?:[ -]?(?:bin|basket))?|(?:recently )?deleted(?:[ -]?(?:items|messages|files|mail))?|papierkorb|geloschte (?:objekte|elemente)|corbeille|elements supprimes|papelera(?: de reciclaje)?|elementos eliminados|cestino|lixeira|prullenbak)$/;
const NAMES_OF_GOOGLE = /^\[(?:gmail|google mail)\]$/;

const plain = (s: string): string =>
  s.normalize('NFKD').replaceAll(/\p{M}/gu, '').replaceAll('_', ' ').toLowerCase().trim();
function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
/** The parts of a path, a link or the name of a mailbox. */
export const partsOfPlace = (place: string): string[] =>
  decoded(place)
    .split(/[/\\]+/u)
    .map((x) => x.trim())
    .filter((x) => x !== '');

/**
 * Whether something that is put there is deleted to its owner (R-606, point 9). In a path `bin` is a folder of programs;
 * alone, or in a mailbox at Google, it is the Trash.
 */
export function isTrash(place: string): boolean {
  const parts = partsOfPlace(place).map(plain);
  return parts.some(
    (x, i) =>
      NAME.test(x) || (x === 'bin' && (parts.length === 1 || NAMES_OF_GOOGLE.test(parts[i - 1] ?? ''))),
  );
}
