import type { Act } from '../route/acts.ts';
import type { Home } from '../schema/types.ts';

/** What the model that answers says a sentence is. It picks one of these, and has no word of its own (R-372). */
export const TEACH_AS = [
  ...(['task', 'task_rule', 'bot_rule', 'all_bots_rule'] as const),
  ...(['remove_task', 'remove_rule', 'rename_task', 'undo'] as const),
];
export type TeachAs = (typeof TEACH_AS)[number];
/** The home of what the model means, and what is to be done there. */
export const HOME_OF: Readonly<Record<TeachAs, { home: Home; act?: Act }>> = {
  ...{ task: { home: 'task' }, task_rule: { home: 'task_rule' }, bot_rule: { home: 'bot_rule' } },
  ...{ all_bots_rule: { home: 'all_bots_rule' }, remove_task: { home: 'task', act: 'remove' } },
  ...{ remove_rule: { home: 'task_rule', act: 'remove' }, rename_task: { home: 'task', act: 'rename' } },
  undo: { home: 'task', act: 'undo' },
};
/** Which of the owner's messages teach, and how the model reads them. `sentence`: its number in the message, from 1. */
export interface TeachAsk {
  messageIds: string[];
  task?: string;
  as?: TeachAs;
  sentence?: number;
  /** Of an undo: which of the last changes, by its number in the note. Without it, what the owner's words name. */
  change?: number;
}
