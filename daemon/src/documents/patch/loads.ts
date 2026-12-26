import { short } from '../answer.ts';
import { Parts, plain, utf8 } from './zip.ts';

/** Kinds of parts that the app takes in as soon as the file is opened, in words for the owner. */
const KINDS: Readonly<Record<string, string>> = {
  attachedTemplate: 'a template',
  image: 'a picture',
  oleObject: 'an object',
  subDocument: 'a part of the text',
  frame: 'a page',
};
const MOST_NAMED = 10;

/** Whether an address leads to another computer. A path on the disk of whoever made the file does not. */
export function isAway(target: string): boolean {
  const address = decoded(plain(utf8(target)))
    .trim()
    .replaceAll('\\', '/');
  if (/^file:/i.test(address)) return /^file:(?:\/\/(?!localhost\/)[^/]|\/{4})/i.test(address);
  return address.startsWith('//') || /^[a-z][\w+.-]+:/i.test(address);
}
function decoded(address: string): string {
  try {
    return decodeURIComponent(address);
  } catch {
    return address; // a lone % in it, so it is read as it stands
  }
}

/** What a Word file or a deck takes from another computer when it is opened. A link waits for the reader. */
export function loadsIn(bytes: Buffer): string[] {
  const says = new Parts(bytes).outside
    .filter(({ type, target }) => type !== 'hyperlink' && isAway(target))
    .map(
      ({ type, target }) =>
        `${KINDS[type] ?? `a part (${short(type, 40)})`} from ${short(plain(utf8(target)), 120)}`,
    );
  const all = [...new Set(says)];
  const more = all.length - MOST_NAMED;
  return more > 0 ? [...all.slice(0, MOST_NAMED), `and ${more} more`] : all;
}
