import type { HomeFile, HomeView } from '../../bots/home-repo.ts';
import { XinuError } from '../../errors.ts';
import { readJournal } from '../../memory/notes.ts';
import { readTask } from '../schema/check.ts';
import type { TaskJson } from '../schema/types.ts';
import { allowsMore, changesBeside, isSameThing } from './change.ts';
import { STANDING } from './rules.ts';

/** What a change takes away of what the owner has said: whole tasks by their titles, and rules, places and steps. */
export interface Loss {
  tasks: string[];
  words: string[];
}
/**
 * A change takes something away, and this conversation has read text from outside: nothing is written before the owner
 * has tapped (R-529).
 */
export class NeedsTap extends Error {
  readonly loss: Loss;
  constructor(loss: Loss) {
    super('this needs a tap of the owner');
    this.name = 'NeedsTap';
    this.loss = loss;
  }
}

const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const TASK = /^bots\/[^/]+\/skills\/[^/]+\/task\.json$/u;
const RULES = /^bots\/[^/]+\/corrections\.md$/u;

/** The one check of what goes or allows more, whatever sentence, tap or tool it came from. It reads files, and no words. */
export function lossOf(view: HomeView | null, files: readonly HomeFile[]): Loss {
  const out: Loss = { tasks: [], words: [] };
  for (const { path, text } of files) {
    const before = view?.read(path) ?? null;
    if (before === null) continue;
    if (TASK.test(path)) {
      const [was, is] = [taskIn(before), text === null ? null : taskIn(text)];
      if (was === null) continue;
      if (is === null) out.tasks.push(was.title);
      else out.words.push(...lostIn(was, is));
    } else if (path === STANDING || RULES.test(path)) {
      const now = new Set(linesOf(text ?? '').map(letters));
      out.words.push(...linesOf(before).filter((l) => !now.has(letters(l))));
    }
  }
  return out;
}
export const isNoLoss = (l: Loss): boolean => l.tasks.length + l.words.length === 0;

function lostIn(was: TaskJson, is: TaskJson): string[] {
  return [
    ...was.rules
      .filter(
        (r) =>
          !is.rules.some((n) => isSameThing(r, n) && !allowsMore(r.check, n.check) && !changesBeside(r, n)),
      )
      .map((r) => r.words),
    ...was.sources
      .filter((s) => !is.sources.some((n) => n.id === s.id && n.origin === s.origin))
      .map((s) => s.label),
    ...was.steps
      .filter((s) => !is.steps.some((n) => letters(n.text) === letters(s.text)))
      .filter((s) => !was.sources.some((x) => letters(s.text).includes(letters(x.label))))
      .map((s) => s.text),
    ...(was.exact && !is.exact ? ['in exactly this order'] : []),
  ];
}
const taskIn = (json: string): TaskJson | null => {
  try {
    return readTask(json);
  } catch (e) {
    if (e instanceof XinuError) return null;
    throw e;
  }
};
const linesOf = (text: string): string[] =>
  text.split('\n').flatMap((line) => {
    const [read] = readJournal(line);
    const words = (read?.text ?? line).replace(/^\s*[-*]\s*/u, '').trim();
    return words === '' || words.startsWith('#') ? [] : [words];
  });
