/** A comma that parts two things, as text of a pattern. The one in "1,200" stands between two digits and parts nothing. */
export const COMMA = String.raw`(?:(?<!\d),|,(?!\d))`;
/** What parts a thing from the place where it is: "Cars at Rondo". */
export const PLACED = /\s(?:at|on|from|in|with|via|through|bei|auf|en|chez|sur)\s/iu;
/** The place alone, of the owner's words for it. */
export const placeNamed = (label: string): string => ` ${label}`.split(PLACED).at(-1)?.trim() ?? label;

/** "Cars at Rondo", "Kestrel", "Wayline": names alone go with what stands before them. */
export function together<T extends { label: string }>(places: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (const p of places) {
    const last = groups.at(-1);
    if (last !== undefined && !PLACED.test(` ${p.label} `)) last.push(p);
    else groups.push([p]);
  }
  return groups;
}

const LITTLE = new Set(
  `the a an and or of in on at to for with without me my i you your it its that this these those them they is are be do does
  don not no never always any anything from now future please also too more longer rule rules drop forget remove show give
  tell again can may should again ok okay about one ones skip leave out include check use take will would want need`.split(
    /\s+/,
  ),
);
/** The words of a text that say what it is about, without their endings. */
export const meant = (s: string): Set<string> =>
  new Set(
    (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((w) => !LITTLE.has(w) && w.length > 1)
      .map((w) => (w.length > 4 ? w.replace(/(?:ings?|ies|es|s|en|e)$/u, '') : w)),
  );
/** How much of the shorter of two texts stands in the other, from 0 to 1 (rule 12 of the lane). */
export function shared(a: string, b: string): number {
  const [x, y] = [meant(a), meant(b)];
  const least = Math.min(x.size, y.size);
  return least === 0 ? 0 : [...x].filter((w) => y.has(w)).length / least;
}

const OF_ASKING = new Set(
  'when whenever every time each if ask asks asked say says said you to do look check find get give look at'
    .split(' ')
    .map((w) => [...meant(w)][0] ?? w),
);
/** Whether a word only says that something is to be looked for. */
export const isAsking = (word: string): boolean => [...meant(word)].every((w) => OF_ASKING.has(w));
/** The name of an input, as in "hotels in [place]", says nothing of what a task is about. */
const topic = (s: string): string =>
  [...meant(s.replace(/\[[^\]]*\]/gu, ' '))].filter((w) => !OF_ASKING.has(w)).join(' ');
/** Whether two tasks are for the same: asked for with the same words, and working at the same places. */
export function isSameTask(
  a: { when: string; title: string; places: readonly string[] },
  b: { when: string; title: string; places: readonly string[] },
): boolean {
  const [x, y] = [a, b].map((t) => topic(`${t.when} ${t.title}`));
  if (x === undefined || y === undefined || shared(x, y) < 0.5) return false;
  return shared([x, ...a.places].join(' '), [y, ...b.places].join(' ')) > 0.6;
}

const HOST =
  /(?<![\p{L}\p{N}@.-])(?:https?:\/\/)?((?:[\p{L}\p{N}-]+\.)+[a-z]{2,24})(?![\p{L}\p{N}-]|\.[\p{L}\p{N}])/giu;
/** The names of sites that stand in the words themselves, and where. A name of a file is none. */
export const hostsIn = (words: string): { host: string; start: number }[] =>
  [...words.matchAll(HOST)].flatMap((m) => {
    const host = (m[1] ?? '').toLowerCase();
    const isFile = /\.(?:pdf|docx?|xlsx?|csv|txt|png|jpe?g|md|json|zip|pptx?)$/.test(host);
    if (isFile || /^\d/.test(host.split('.').at(-1) ?? '')) return [];
    return [{ host, start: m.index + m[0].length - (m[1] ?? '').length }];
  });
