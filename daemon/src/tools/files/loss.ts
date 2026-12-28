/** From so many lines on, another text in the place of all of them is no edit any more. */
const WHOLE_TEXT = 3;
const linesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

/**
 * Whether something that stood in a text is gone once `after` stands in its place. A line that another one takes the place
 * of is changed and not deleted. Undefined: there is less than before, or nothing of it is left, and whether something was
 * taken out or only said in another way no code can tell.
 */
export function lossIn(before: string, after: string): boolean | undefined {
  const [old, next] = [linesOf(before), linesOf(after)];
  if (old.length === 0) return false;
  if (next.length === 0) return true;
  const left = new Map<string, number>();
  for (const l of next) left.set(l, (left.get(l) ?? 0) + 1);
  let gone = 0;
  for (const l of old) {
    const n = left.get(l) ?? 0;
    if (n === 0) gone++;
    else left.set(l, n - 1);
  }
  const came = next.length - (old.length - gone);
  if (gone === 0) return false;
  if (came === 0) return true;
  return came < gone || (gone === old.length && gone >= WHOLE_TEXT) ? undefined : false;
}
