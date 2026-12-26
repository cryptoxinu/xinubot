/**
 * Whether one of these is there once more than before. As long as the two go on alike, nothing is counted: most changes
 * leave most of a file as it was.
 */
export function gains(was: Iterable<string>, is: Iterable<string>): boolean {
  const [before, now] = [was[Symbol.iterator](), is[Symbol.iterator]()];
  let [old, next] = [before.next(), now.next()];
  while (old.done !== true && next.done !== true && old.value === next.value)
    [old, next] = [before.next(), now.next()];
  if (next.done === true) return false;

  const there = new Map<string, { left: number }>();
  for (; old.done !== true; old = before.next()) {
    const known = there.get(old.value);
    if (known === undefined) there.set(old.value, { left: 1 });
    else known.left += 1;
  }
  for (; next.done !== true; next = now.next()) {
    const known = there.get(next.value);
    if (known === undefined || known.left === 0) return true;
    known.left -= 1;
  }
  return false;
}
