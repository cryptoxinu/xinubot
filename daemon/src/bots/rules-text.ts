import { readJournal } from '../memory/notes.ts';
import type { HomeView } from './home-repo.ts';

/** The most of them that stand in a prompt. The newest ones hold, when more were said. */
const MOST_CHARACTERS = 4_000;

/** What the owner told a bot about how it works, in one space: the lines of its `corrections.md` that are theirs. */
export function rulesText(view: HomeView | null, bot: string, space: string): string {
  const lines = readJournal(view?.read(`bots/${bot}/corrections.md`) ?? '')
    .filter((l) => l.space === space && l.origin === 'owner')
    .map((l) => `- ${l.text}`);
  let length = 0;
  const newest = lines.reverse().filter((l) => (length += l.length + 1) <= MOST_CHARACTERS);
  return newest.length === 0
    ? ''
    : `What the owner has told you about how you work. It is for you alone, so it holds where a standing rule for all bots says otherwise:\n${newest.reverse().join('\n')}`;
}
