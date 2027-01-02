const answers: { clear(): void }[] = [];
let isReading = false;
/**
 * A question about one piece of a text, asked dozens of times while the text is read. The answers are kept for that one
 * reading: the pieces can be a password, so nothing of them stays behind.
 */
export function remembered<T>(ask: (piece: string) => T, limit = Infinity): (piece: string) => T {
  const known = new Map<string, T>();
  answers.push(known);
  return (piece) => {
    if (!isReading) return ask(piece);
    const there = known.get(piece);
    if (there !== undefined || known.has(piece)) return there as T;
    const said = ask(piece);
    if (known.size < limit) known.set(piece, said);
    return said;
  };
}
/** Everything asked inside is remembered until it returns. */
export function reading<T>(read: () => T): T {
  if (isReading) return read();
  isReading = true;
  try {
    return read();
  } finally {
    isReading = false;
    for (const known of answers) known.clear();
  }
}
