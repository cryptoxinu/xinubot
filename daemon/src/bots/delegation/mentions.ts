/** A bot as the owner may name it. */
export interface Callable {
  slug: string;
  name: string;
}

const PART_OF_A_WORD = /[\p{L}\p{N}_-]/u;
/** Before an @ that calls somebody nothing stands that would make it an address, a path or a part of a word. */
const NO_CALL_AFTER = /[\p{L}\p{N}_.%+\-/@=&#]$/u;
/** After the name a word may end, and a sentence, but an address may not go on. */
const goesOn = (rest: string): boolean =>
  PART_OF_A_WORD.test([...rest][0] ?? '') || /^[.@][\p{L}\p{N}]/u.test(rest);

/** Each call once, in order. A tap writes @[slug]. For a typed @name or @slug the longest name counts. */
export function calledIn<T extends Callable>(words: string, bots: readonly T[]): T[][] {
  const names = bots
    .flatMap((bot) =>
      [...new Set([bot.name, bot.slug].map((n) => n.toLowerCase()))].map((name) => ({ bot, name })),
    )
    .filter(({ name }) => name !== '')
    .toSorted((a, b) => b.name.length - a.name.length);
  const found = new Map<string, T[]>();
  for (const { index } of words.matchAll(/@/gu)) {
    if (NO_CALL_AFTER.test(words.slice(0, index))) continue;
    const rest = words.slice(index + 1);
    // A queued choice cannot be taken over by a new display name, even if the chosen bot is gone.
    const choice = /^\[([a-z0-9-]+)\]/u.exec(rest);
    if (choice !== null) {
      const chosen = bots.find((bot) => bot.slug === choice[1]);
      if (chosen !== undefined && !goesOn(rest.slice(choice[0].length))) found.set(chosen.slug, [chosen]);
      continue;
    }
    const first = names.find(
      ({ name }) => rest.slice(0, name.length).toLowerCase() === name && !goesOn(rest.slice(name.length)),
    );
    if (first === undefined) continue;
    // Two may have the same name. Who is meant is not guessed here.
    const same = names.filter((n) => n.name === first.name).map((n) => n.bot);
    found.set(same.map((b) => b.slug).join(' '), same);
  }
  return [...found.values()];
}
