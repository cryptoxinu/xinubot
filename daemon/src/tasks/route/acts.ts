import type { Home } from '../schema/types.ts';
import { any } from './cues.ts';

/** What the owner wants done with a thing that is there already. It has no home of its own (R-374). */
export type Act = 'remove' | 'rename' | 'undo';
export interface ActReading {
  act: Act;
  home: Home;
  sure: boolean;
  task?: string;
  /** For `rename`: the new name, in small letters. */
  to?: string;
}
export interface ActAround {
  /** The task that the words name. */
  named: string | null;
  /** What it goes by, in small letters: its title and its name. */
  names?: readonly string[];
  recent: string | null;
  /** The home of what was taught or changed last in this thread. */
  last: Home | null;
}

const OPENS = String.raw`^(?:(?:in (?:the |my )?[^,]{2,40},|no|actually|just|and|also|oh|wait|now|then|you (?:can|may|should)|can you|could you|would you|i want you to|i'd like you to|let's)[ ,]+)*`;
const REMOVE = new RegExp(
  `${OPENS}(?:forget|delete|remove|drop|unlearn|scrap|erase|cancel|get rid of|throw (?:out|away)|vergiss|lösch\\p{L}*|olvida|borra|oublie|supprime)(?![\\p{L}])`,
  'u',
);
const RENAME = new RegExp(
  `${OPENS}(?:rename|change the (?:name|title) of|give .{2,60}? (?:a|the) (?:new|other|better) name|benenne)(?![\\p{L}])`,
  'u',
);
const CALL = new RegExp(`${OPENS}(?:call|name) (.+)$`, 'u');
const UNDO = new RegExp(
  `${OPENS}(?:undo|revert|take (?:that|it|this|the last (?:one|change)) back|take back (?:that|the last (?:one|change))|(?:change|put|turn|set) (?:it|that|this) back|go back to (?:how|what|the way) it was|the way it was before|mach das rückgängig|deshazlo|annule)(?![\\p{L}])`,
  'u',
);
const RULE = any('rules?|regel\\p{L}*|regla|règle');
const TASK = any('tasks?|aufgabe|tarea|tâche');
/** Words that make the object something else: a file, a mail, a part of a text. */
const OTHER = any(
  `files?|folders?|photos?|pictures?|documents?|mails?|e-mails?|messages?|sheets?|columns?|rows?|paragraphs?|sentences?|
   sections?|slides?|pages?|headings?|events?|meetings?|appointments?|contacts?|accounts?|subscriptions?|orders?|bookings?|
   drafts?|reminders?|alarms?|songs?|playlists?|branch\\p{L}*|repo\\p{L}*|tabs?|datei\\p{L}*`.replace(
    /\s+/g,
    '',
  ),
);
const IT = /^(?:it|this|that|this one|that one|this task|that task|the task|das|esto?|ça)(?![\p{L}])/u;
const LITTLE =
  /(?<![\p{L}])(?:about|how|to|do|my|the|a|an|that|this|task|tasks|thing|of|for|again|now|all|whole|entire|completely|please|you|i|we|can|don't|need|it|any ?more|altogether|entirely)(?![\p{L}])/gu;

/** Things of the world that can be undone or cancelled, and are no change of a task. */
export const DONE_THINGS = OTHER;
const afterwards =
  (form: RegExp) =>
  (plain: string): string | null => {
    const m = form.exec(plain);
    return m === null ? null : plain.slice(m.index + m[0].length);
  };
/** What stands after a word that takes back, or after one that takes away. Null: there is none. */
export const undoesIn = afterwards(UNDO);
export const removesIn = afterwards(REMOVE);

/** The name of a task as somebody says it, and as it is written. */
export const spelled = (name: string): string[] => [name.replaceAll('-', ' '), name];
/** Whether the words hold no more than one of these names; beside a name, one word too many is a slip. */
const nothingLeft = (rest: string, names: readonly string[]): boolean => {
  const words = names.reduce((w, name) => w.replaceAll(name, ' '), rest);
  return (words.replace(LITTLE, ' ').match(/[\p{L}\p{N}]+/gu) ?? []).length <= (names.length === 0 ? 0 : 1);
};

/** Whether a sentence in plain small letters takes away, renames or takes back, and of what. Null: none of these. */
export function readAct(said: string, a: ActAround): ActReading | null {
  const of = (home: Home, act: Act, sure: boolean, task: string | null, to?: string): ActReading => ({
    ...{ act, home, sure },
    ...(task === null ? {} : { task }),
    ...(to === undefined ? {} : { to }),
  });
  if (UNDO.test(said)) {
    if (OTHER.test(said)) return null;
    if (RULE.test(said) && a.named === null)
      return of(
        a.last === 'task_rule' || a.last === null ? ruleHome(said, a) : a.last,
        'undo',
        a.last !== null,
        a.recent,
      );
    if (a.named !== null) return of('task', 'undo', true, a.named);
    return a.last === null ? null : of(a.last === 'task_rule' ? 'task' : a.last, 'undo', true, a.recent);
  }
  const renaming = RENAME.exec(said);
  const calling = renaming === null ? CALL.exec(said) : null;
  if (renaming !== null && !OTHER.test(said.split(/ (?:to|into|as|in) /u)[0] ?? '')) {
    const to = /^.+? (?:to|into|as|in) (.+)$/u.exec(said.slice(renaming[0].length))?.[1];
    const rest = said.slice(renaming[0].length).trim();
    const task = a.named ?? (IT.test(rest) ? a.recent : null);
    if (task !== null || TASK.test(said))
      return of('task', 'rename', task !== null && to !== undefined, task, to);
    return null;
  }
  if (calling !== null) {
    const rest = calling[1] ?? '';
    const it = IT.exec(rest);
    const title = a.named === null ? '' : (a.names ?? spelled(a.named)).find((x) => rest.includes(x));
    const at = a.named === null || title === undefined ? -1 : rest.indexOf(title);
    const task = it !== null ? a.recent : at >= 0 && at <= 4 ? a.named : null;
    const to = (it === null ? rest.slice(at + (title?.length ?? 0)) : rest.slice(it[0].length))
      .replace(/ (?:from now on|instead|now)$/u, '')
      .trim();
    if (
      task === null ||
      to === '' ||
      to.split(' ').length > 5 ||
      /^(?:a|an|off|back|and|when|if) /u.test(`${to} `)
    )
      return null;
    return of('task', 'rename', true, task, to);
  }
  const removing = REMOVE.exec(said);
  if (removing === null) return null;
  const rest = said.slice(removing[0].length).trim();
  if (RULE.test(rest))
    return of(ruleHome(said, a), 'remove', a.named !== null || a.last !== null, a.named ?? taskOf(a));
  if (OTHER.test(rest) && a.named === null) return null;
  if (a.named !== null && nothingLeft(rest, a.names ?? spelled(a.named)))
    return of('task', 'remove', true, a.named);
  // "The task about prices" is one that is told, and not the one that was talked of.
  const isIt = IT.test(rest) && nothingLeft(rest.replace(IT, ''), []);
  if (TASK.test(rest)) return of('task', 'remove', isIt && a.recent !== null, isIt ? a.recent : null);
  // Just after a receipt "forget it" can mean that; it can mean what was talked of too.
  if (isIt && a.last !== null) return of(a.last === 'task_rule' ? 'task' : a.last, 'undo', false, a.recent);
  return null;
}
const ALL = any('all (?:of you|bots)|every bot|all my bots|everyone|everybody|general(?: rule)?|überall');
const taskOf = (a: ActAround): string | null =>
  a.last === 'task' || a.last === 'task_rule' ? a.recent : null;
/** Where a rule lives that nothing names. The rules that are there have the last word (`teach/keep.ts`). */
const ruleHome = (said: string, a: ActAround): Home =>
  a.named !== null
    ? 'task_rule'
    : ALL.test(said)
      ? 'all_bots_rule'
      : a.last === 'all_bots_rule' || a.last === 'bot_rule'
        ? a.last
        : a.recent !== null
          ? 'task_rule'
          : 'bot_rule';
