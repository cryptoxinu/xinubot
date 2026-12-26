/** A comma that parts two things, as text of a pattern. The one in "1,200" stands between two digits and parts nothing. */
export const COMMA = String.raw`(?:(?<!\d),|,(?!\d))`;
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
const topic = (s: string): string => [...meant(s)].filter((w) => !OF_ASKING.has(w)).join(' ');
/** Whether two tasks are for the same: asked for with the same words, and working at the same places. */
export function isSameTask(
  a: { when: string; title: string; places: readonly string[] },
  b: { when: string; title: string; places: readonly string[] },
): boolean {
  const [x, y] = [a, b].map((t) => topic(`${t.when} ${t.title}`));
  if (x === undefined || y === undefined || shared(x, y) < 0.5) return false;
  return shared([x, ...a.places].join(' '), [y, ...b.places].join(' ')) > 0.6;
}
