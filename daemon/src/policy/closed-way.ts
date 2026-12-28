import type { Decision } from './types.ts';

// What the model hears of a block, so that it says in one sentence what would settle it instead of "that is not allowed"
// (R-699, point 2). It names who can change it and where, and never another way to the very same thing: a block holds
// whatever tool is taken. What the owner has switched off themselves is their last word on it, as much as a "never".

/** Which rule, for the log and for whoever reads it there. */
const by = (ruleId: string): string => `(${ruleId})`;
const THEIRS = 'Tell the owner in one sentence that this one is theirs to do, and where';
/** For what the owner has set: which setting, and where it stands in the app. */
const setBy = (setting: string, where: string): string =>
  `${setting}. That is final, so do not try it another way. Tell the owner which setting it is, and that they can change it in the app under ${where}`;

const CLOSED: Readonly<Record<string, string>> = {
  'setting.local_only': setBy('the owner has set that words from this space go into no web search', 'Rules'),
  'setting.block': setBy('the owner has set that this act "never happens"', 'Rules'),
  'mode.read_only': setBy('the owner has set you to only look things up', '"What it may do" of this bot'),
  'account.paused': setBy('the owner has paused this account', 'Connections'),
  bot_permission: 'you do not have this tool. The owner can give it to you in the app, or another bot has it',
  automation_tools: 'this automation was set up without this tool. The owner can add it there',
  parent_tools: 'the bot that gave you this work does not have this tool. Say so in the result',
  clock: 'the clock of this Mac went back, so nothing goes out unattended until the owner is there',
  silence_limit: 'the owner has not been here for a while, so nothing goes out until they are',
  'hard.purchase': `paying goes only through what the owner signs for it. ${THEIRS}`,
  'hard.sign': `only the owner signs. ${THEIRS}`,
  'hard.password_change': `only the owner changes a password. ${THEIRS}`,
  'hard.facts': 'code cannot tell yet what this would do, so it is not built for you. Say so',
  'hard.error': 'this could not be judged just now. Try it once more later',
};
const DENIED = 'the owner said never to this. That is final until they take it back under Rules, so leave it';

/** In words for a model, with the rule. Only for a block: what asks has a card. */
export function closedWay({ answer, rules }: Pick<Decision, 'answer' | 'rules'>): string | null {
  const id = rules.at(-1)?.ruleId;
  if (answer !== 'block' || id === undefined) return null;
  const known = CLOSED[id] ?? (id.startsWith('denial.') ? DENIED : undefined);
  if (known !== undefined) return `${known} ${by(id)}`;
  return id.startsWith('hard.') ? `no bot reaches this, whatever the settings. ${THEIRS} ${by(id)}` : null;
}
