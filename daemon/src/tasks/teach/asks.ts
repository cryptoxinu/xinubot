import type { Home, Span, TaskJson } from '../schema/types.ts';
import { type Found } from './keep-parts.ts';
import type { Source } from '../../vault/items.ts';
import type { Loss } from './loss.ts';
import type { Offer } from './offered.ts';
import type { RuleHome } from './rules.ts';
import { forAll, voiced } from './voice.ts';

/** What a button of a question does. It holds ids and places, and of a name the new one. `task`: its id. */
export type Wish =
  | { do: 'nothing' }
  | ({ do: 'learn'; task?: string } & Span)
  | ({ do: 'say'; task: string } & Span)
  | ({ do: 'rule'; home: RuleHome } & Span)
  | ({ do: 'give'; task: string; source?: string } & Span)
  | { do: 'drop_task'; task: string }
  | { do: 'drop_rule'; task?: string; rule: string }
  | { do: 'rename'; task: string; to: string }
  | { do: 'undo'; task?: string; version: string }
  | { do: 'undo_value'; item: string; source: Source }
  /** A value of somebody else takes the place of the owner's own. */
  | { do: 'use_value'; item: string; source: Source }
  /** All that one answer changed. */
  | { do: 'undo_all'; of: Wish[] };
export interface Ask {
  prompt: string;
  options: Record<string, Wish>;
}
/** A question of code, with where the thing lives that it is about. */
export interface Asked {
  text: '';
  home: Home;
  task?: string;
  ask: Ask;
}

const NOTHING: Wish = { do: 'nothing' };
const LEAVE = 'Leave it as it is';
/** So many things to choose from fit on a card. What is left out is said. */
export const MOST = 5;
export const short = (s: string, max = 60): string => {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).replace(/\s+\S*$/u, '')}…`;
};
export const bare = (s: string): string => s.replace(/[.!]+$/u, '');

/** One wish for each thing that could be meant, and one button that does nothing. */
export function asks(home: Home, prompt: string, options: readonly [string, Wish][]): Asked | null {
  if (options.length === 0) return null;
  const shown: Record<string, Wish> = {};
  for (const [text, wish] of options.slice(0, MOST)) {
    // Two that read the same are two all the same.
    let label = text;
    for (let n = 2; Object.hasOwn(shown, label); n += 1) label = `${text} (${n})`;
    shown[label] = wish;
  }
  const more = options.length - MOST;
  const rest = more > 0 ? ` There ${more === 1 ? 'is 1 more' : `are ${more} more`}: say its name.` : '';
  return { text: '', home, ask: { prompt: `${prompt}${rest}`, options: { ...shown, [LEAVE]: NOTHING } } };
}
/** A rule on a button: its words, and whose it is. */
export const ruleOption = (f: Found): string => {
  const isForAll = f.line?.home === 'all_bots_rule';
  const whose = f.task?.title ?? (isForAll ? 'all bots' : 'this bot');
  return `${bare(short(voiced(isForAll ? forAll(f.words) : f.words)))} (${whose})`;
};
export const whichRule = (like: readonly Found[], home: Home): Asked | null =>
  asks(
    home,
    like.length === 1 ? 'Take this rule out?' : 'Which rule do you mean?',
    like.map((f) => [
      ruleOption(f),
      { do: 'drop_rule', rule: f.rule, ...(f.task === undefined ? {} : { task: f.task.id }) },
    ]),
  );
export const whichTask = (
  tasks: readonly TaskJson[],
  prompt: string,
  wish: (t: TaskJson) => Wish,
): Asked | null =>
  asks(
    'task',
    prompt,
    tasks.map((x) => [x.title, wish(x)]),
  );

/** One button for each change that can be meant, and one for all of them. */
export const whichChange = (
  changes: readonly { kind: 'rule' | 'task' | 'value'; name: string; wish: Wish }[],
  all: Wish,
): Asked | null =>
  asks(changes[0]?.kind === 'rule' ? 'bot_rule' : 'task', 'What should I take back?', [
    ...changes
      .slice(0, MOST - 1)
      .map((c): [string, Wish] => [`${c.name.charAt(0).toUpperCase()}${c.name.slice(1)}`, c.wish]),
    ['All of it', all],
  ]);

/** "Use the other password for point.me?", with a button for each when there are several. */
export const whichOffer = (offers: readonly Pick<Offer, 'item' | 'source' | 'what'>[]): Asked | null => {
  const wish = ({ item, source }: Pick<Offer, 'item' | 'source'>): Wish => ({
    do: 'use_value',
    item,
    source,
  });
  const other = (what: string): string => what.replace(/^your /u, 'the other ');
  const [first] = offers;
  if (first === undefined) return null;
  return offers.length === 1
    ? asks('vault', `Use ${other(first.what)} instead of yours?`, [['Use it', wish(first)]])
    : asks(
        'vault',
        'Which one shall I use instead of yours?',
        offers.map((o) => [other(o.what).replace(/^t/u, 'T'), wish(o)]),
      );
};

const quoted = (s: string): string => `"${bare(short(voiced(s), 120))}"`;
const MOST_LOST = 4;
/** What goes, as it is said on a card. */
function lost({ tasks, words }: Loss): string {
  const all = [...tasks.map((t) => `the task ${t}`), ...words.map(quoted)];
  const more = all.length - MOST_LOST;
  return `${all.slice(0, MOST_LOST).join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
}

/**
 * The card before something is done for which the owner's words alone are not enough here: what it does, on one button.
 * `title`: of the task that it is about. `words`: what they said.
 */
export function confirmed(
  wish: Wish,
  o: { title?: string; words: string; rule?: Found; loss?: Loss },
): Asked {
  const { title = '', loss } = o;
  const goes = loss === undefined ? '' : ` ${lost(loss)} would hold no more.`;
  const ask = (home: Home, prompt: string, yes: string): Asked => ({
    ...{ text: '', home, ...('task' in wish && wish.task !== undefined ? { task: wish.task } : {}) },
    ask: { prompt: prompt.trim(), options: { [yes]: wish, [LEAVE]: NOTHING } },
  });
  switch (wish.do) {
    case 'nothing':
    case 'drop_task':
      return ask('task', `Forget ${title}? Its places and rules go with it.`, 'Forget it');
    case 'drop_rule':
      return ask(
        wish.task === undefined ? 'bot_rule' : 'task_rule',
        'Take this rule out?',
        o.rule === undefined ? 'Take it out' : ruleOption(o.rule),
      );
    case 'undo':
      return ask(
        wish.task === undefined ? 'bot_rule' : 'task',
        wish.task === undefined
          ? `Take the last change of your rules back?${goes}`
          : `Take the last change of ${title} back?${goes}`,
        'Take it back',
      );
    case 'use_value':
      return ask('vault', 'Use the other one instead of yours?', 'Use it');
    case 'undo_value':
      return ask('vault', 'Shall what you had in the vault before hold again?', 'Take the new one back');
    case 'undo_all':
      return ask('task', `Take all of the last changes back?${goes}`, 'Take them back');
    case 'rename':
      return ask('task', `Call ${title} "${wish.to}" from now on?`, 'Call it that');
    case 'learn':
      return ask('task', `Shall I learn this for every time? ${quoted(o.words)}`, 'Learn it');
    case 'say':
    case 'give':
      return loss === undefined
        ? ask('task_rule', `Shall I keep this for ${title}? ${quoted(o.words)}`, 'Keep it')
        : ask('task_rule', `Replace? ${lost(loss)} in ${title} would hold no more.`, 'Replace');
    case 'rule':
      return loss === undefined
        ? ask(
            wish.home,
            `Shall I keep this from now on${wish.home === 'all_bots_rule' ? ', for every bot' : ''}? ${quoted(o.words)}`,
            'Keep it',
          )
        : ask(wish.home, `Replace? ${lost(loss)} would hold no more.`, 'Replace');
  }
}
