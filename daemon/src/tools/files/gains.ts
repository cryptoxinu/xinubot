/** Whether one of these is there once more than before. Both are read to their end only when none is. */
export function gains(was: Iterable<string>, is: Iterable<string>): boolean {
  const there = new Map<string, number>();
  for (const x of was) there.set(x, (there.get(x) ?? 0) + 1);
  for (const x of is) {
    const left = there.get(x) ?? 0;
    if (left === 0) return true;
    there.set(x, left - 1);
  }
  return false;
}
