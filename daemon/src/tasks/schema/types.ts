/** The typed parts of a task (R-370): what `task.json` holds beside the owner's words in `SKILL.md`. */
export type InputType =
  'place' | 'airport' | 'date' | 'days' | 'number' | 'money' | 'person' | 'choice' | 'text';
export const INPUT_TYPES: readonly InputType[] = [
  ...(['place', 'airport', 'date', 'days', 'number', 'money', 'person', 'choice', 'text'] as const),
];
export interface TaskInput {
  name: string;
  type: InputType;
  required: boolean;
  choices?: string[];
  assume?: { from: 'memory' | 'calendar' | 'trips' | 'default'; value?: string; words: string };
}
export type Route = 'interface' | 'fetch' | 'browser' | 'tool' | 'by_hand';
export interface TaskSource {
  id: string;
  /** The owner's words for it. */
  label: string;
  /** Scheme and host; none for a connection or a tool. */
  origin?: string;
  route: Route;
  /** An exact public price page supplied by the owner, never a guessed address. */
  page?: string;
  connection?: string;
  tool?: { system: string; step: string };
  /** The id of a connection to a site (R-377). */
  account?: string;
  /** Ids of items of the vault: references, never a value. */
  items?: string[];
  /** The name of the input by the meaning of a field. */
  fields?: Record<string, string>;
}
export type Act = 'book' | 'buy' | 'send' | 'submit' | 'delete';
export type RuleCheck =
  | { kind: 'sources_all' }
  | { kind: 'codes_all' }
  | { kind: 'never_act'; act: Act[] }
  | { kind: 'only_sites'; origins: string[] }
  | { kind: 'never_site'; origin: string }
  | { kind: 'account_at'; origin: string; account: string }
  | { kind: 'leave_out'; field: string; op: 'eq' | 'ne' | 'gt' | 'lt' | 'has'; value: string }
  | { kind: 'limit'; field: string; op: 'max' | 'min'; value: string }
  | { kind: 'order'; by: { field: string; dir: 'asc' | 'desc' }[] }
  | { kind: 'must_show'; field: string }
  | { kind: 'in_order' }
  | { kind: 'ask_before'; act: Act[] }
  | { kind: 'ask_site'; origin: string };
/** Where words of the owner stand. */
export interface Span {
  messageId: string;
  start: number;
  end: number;
}
export interface TaskRule {
  id: string;
  /** His words, byte for byte. */
  words: string;
  from: Span;
  check?: RuleCheck;
}
export interface TaskStep {
  n: number;
  text: string;
  source?: string;
  from: Span[];
}
export type ResultForm = 'comparison' | 'table' | 'text' | 'file';
export type LearnedStep =
  | { do: 'open'; path: string }
  | { do: 'find'; ref: string; role: string; label: string }
  | { do: 'type' | 'choose'; ref: string; input: string }
  | { do: 'press_search' | 'next_page'; ref: string }
  | { do: 'wait'; forRole: string; forLabel: string; seconds: number }
  | { do: 'read'; into: string; rowRole: string; cells: Record<string, { role: string; label: string }> }
  | { do: 'expect'; role: string; label: string };
export interface Unproved {
  host: string;
  version: number;
  proved: false;
  steps: LearnedStep[];
}
export interface TaskJson {
  /** Inert until proved on this installation. Neither a source nor an instruction to the model. */
  learned?: Unproved[];
  v: 1;
  /** What tables, events and the apps call it. The name is made of the owner's words and stays in `home/` (R-528). */
  id: string;
  name: string;
  title: string;
  when: string;
  notFor: string[];
  inputs: TaskInput[];
  sources: TaskSource[];
  steps: TaskStep[];
  exact: boolean;
  rules: TaskRule[];
  result: { form: ResultForm; fields?: string[]; fresh?: Record<string, number> };
  tool?: { system: string };
  madeBy: 'owner' | 'bot';
  taughtAt: string;
}
/** Where a statement of the owner goes (R-374). */
export type Home = 'task' | 'task_rule' | 'bot_rule' | 'all_bots_rule' | 'memory' | 'vault' | 'routine';
export interface Statement extends Span {
  home: Home;
  task?: string;
}
