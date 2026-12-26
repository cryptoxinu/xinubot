import { XinuError } from '../errors.ts';
import { readJournal } from '../memory/notes.ts';
import type { HomeView } from './home-repo.ts';

/** The most of them that stand in a prompt, in one space. A file that holds more is from before `requireRoom`. */
const MOST_CHARACTERS = 4_000;

/** The owner's lines of such a file by their space, as they stand in a prompt. */
const linesOf = (text: string): Map<string, string[]> =>
  new Map(
    [
      ...Map.groupBy(
        readJournal(text).filter((l) => l.origin === 'owner'),
        (l) => l.space,
      ),
    ].map(([space, lines]) => [space, lines.map((l) => `- ${l.text}`)]),
  );
const lengthOf = (lines: readonly string[] = []): number => lines.reduce((n, l) => n + l.length + 1, 0);

/**
 * Refuses a file of rules that says more in one space than its bot would read there, since an older rule would end
 * without a word. What was too much before may be changed as long as it does not grow.
 */
export function requireRoom(path: string, text: string, before: string): void {
  const was = linesOf(before);
  for (const [space, lines] of linesOf(text)) {
    const length = lengthOf(lines);
    if (length <= MOST_CHARACTERS || length <= lengthOf(was.get(space))) continue;
    // Then nothing that is taken out makes room for the newest.
    if ((lines.at(-1)?.length ?? 0) >= MOST_CHARACTERS)
      throw new XinuError('invalid_argument', `a rule is longer than ${MOST_CHARACTERS} characters`);
    throw new XinuError('invalid_argument', 'the list of your rules for this bot is full', {
      ...{ field: 'text', path, limit: MOST_CHARACTERS },
    });
  }
}

/** What the owner told a bot about how it works, in one space: the lines of its `corrections.md` that are theirs. */
export function rulesText(view: HomeView | null, bot: string, space: string): string {
  const lines = linesOf(view?.read(`bots/${bot}/corrections.md`) ?? '').get(space) ?? [];
  let length = 0;
  const newest = lines.toReversed().filter((l) => (length += l.length + 1) <= MOST_CHARACTERS);
  return newest.length === 0
    ? ''
    : `What the owner has told you about how you work. It is for you alone, so it holds where a standing rule for all bots says otherwise:\n${newest.reverse().join('\n')}`;
}
