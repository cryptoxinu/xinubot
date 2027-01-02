import { foldedName } from '../bots/home-paths.ts';

/** In bytes of UTF-8. Every file system takes 255, and the ending and a number come behind it. */
const LONGEST = 160;
/** What a path, a shell or another system gives a meaning. */
const SIGNS = /[/\\:*?"<>|]/g;
/** Controls, marks that turn the direction of writing, and what no font shows. */
const UNSEEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\u2028\u2029]/gu;

/** A name of the owner's as it may stand in a folder of any system. */
export function safeName(text: string, instead = 'Untitled'): string {
  const plain = text
    .normalize('NFC')
    .replace(UNSEEN, ' ')
    .replace(SIGNS, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  return cut(plain, LONGEST) || instead;
}
function cut(text: string, most: number): string {
  let [size, end] = [0, 0];
  for (const letter of text) {
    size += Buffer.byteLength(letter);
    if (size > most) break;
    end += letter.length;
  }
  return text.slice(0, end).trimEnd();
}

/** The ending of a file name with its dot, or nothing. */
const ENDING = /\.[A-Za-z0-9]{1,12}$/;

/** Gives each file of the archive a name of its own, also on a disk to which `A` and `a` are the same. */
export class Names {
  readonly #taken = new Set<string>();

  take(folder: string, name: string, ending?: string): string {
    const safe = safeName(name);
    const own = ending ?? ENDING.exec(safe)?.[0] ?? '';
    const base = ending === undefined && own !== '' ? safe.slice(0, -own.length) || 'Untitled' : safe;
    for (let n = 1; ; n++) {
      const path = `${folder}${base}${n === 1 ? '' : ` ${n}`}${own}`;
      const key = foldedName(path);
      if (this.#taken.has(key)) continue;
      this.#taken.add(key);
      return path;
    }
  }
}
