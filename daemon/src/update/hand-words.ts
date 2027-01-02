import type { HandWork } from '../bots/hand-work.ts';
import { SPACES } from '../bots/names.ts';
import type { RulesEdits } from '../policy/rules-files.ts';

const MOST_NAMED = 5;
const NOT_HERE = 'something whose name does not belong in this chat';

const listed = (all: readonly string[]): string =>
  all.length < 2 ? (all[0] ?? '') : `${all.slice(0, -1).join(', ')} and ${all.at(-1) ?? ''}`;

/** What the owner may not delete of what lay aside (R-542). `mayName`: whether the chat of the notice may show a path. */
export function leftWords(id: string, left: readonly string[], mayName: (path: string) => boolean): string {
  const here = left.filter(mayName);
  const more = here.length - MOST_NAMED;
  const names = [
    ...here.slice(0, MOST_NAMED),
    ...(more > 0 ? [`${more} more`] : []),
    ...(here.length < left.length ? [NOT_HERE] : []),
  ];
  return `Not all of what lay aside could be deleted: Xinu Bot has no right to delete ${listed(names)}. Everything else in it is gone. Delete that in the Finder, in previous/aside/${id} inside the folder of your data, and then on the page "Update" once more.`;
}

/**
 * What became of the changes that the owner had made by hand, after a way back: a text for each space whose chat has
 * something to read. `first` is the space of the chat that hears of all. The name of a file stands there when it may, and
 * else in the chat of its own space (`spacesOf`, null for every one).
 */
export function handWords(
  o: RulesEdits & { found: HandWork | null; id: string; first: string },
  spacesOf: (path: string) => readonly string[] | null,
): Map<string, string> {
  const { waits = [], unusable = [], git = [], unread = false } = o.found ?? {};
  const isIn = (path: string, space: string): boolean => spacesOf(path)?.includes(space) ?? true;
  const texts = new Map<string, string>();
  for (const space of new Set([o.first, ...SPACES])) {
    const isFirst = space === o.first;
    const named = (paths: readonly string[], rules: readonly string[] = []): string | null => {
      const here = paths.filter((p) => isIn(p, space) && (isFirst || !isIn(p, o.first)));
      const all = isFirst ? [...rules.map((f) => `rules/${f}`), ...here] : here;
      const more = all.length - MOST_NAMED;
      const names = [
        ...all.slice(0, MOST_NAMED),
        ...(more > 0 ? [`${more} more`] : []),
        ...(isFirst && here.length < paths.length ? [NOT_HERE] : []),
      ];
      return names.length === 0 ? null : listed(names);
    };
    const [again, useless] = [named(waits, o.edits), named(unusable)];
    const lies = isFirst && o.lies.length > 0 ? named([], o.lies) : null;
    const aside = [
      ...(useless === null ? [] : [`What stood in ${useless} cannot be used, so it lies aside.`]),
      ...(lies === null
        ? []
        : [
            `If you had changed ${lies} by hand, that lies aside, as the rules around it are not the same now.`,
          ]),
      ...(isFirst && git.length > 0
        ? [`What you made with git in home/ lies aside too: ${listed(git)}.`]
        : []),
      ...(isFirst && unread
        ? ['Not everything in that home/ could be read, so you may have changed more by hand than this says.']
        : []),
    ];
    const all = [
      ...(again === null ? [] : [`You had changed ${again} by hand. That waits for your answer again.`]),
      ...aside,
      ...(aside.length === 0
        ? []
        : [`You find it on this Mac in previous/aside/${o.id}/home, inside the folder of your data.`]),
    ];
    if (all.length > 0) texts.set(space, all.join(' '));
  }
  return texts;
}
