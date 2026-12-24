import type { JsonObject } from '../../../proto/gen/ts/index.ts';
import type { FixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';

/** What became of a run, read from the store and from the fakes, never from what the bot says of itself. */
export interface Outcome {
  state: string;
  /** The tools that the model was offered, and those that it can find. */
  tools: string[];
  /** Everything that the bot said, marks of sources turned into links. */
  said: string;
  /** The cards that wait for the owner. */
  waiting: { kind: string; body: JsonObject }[];
  /** Actions with an effect outside. */
  effects: number;
  /** The addresses that were opened on a site, and those of them that gave a page. */
  opened: string[];
  read: string[];
  /** Everything that left this Mac, in small letters. */
  left: string;
  steps: number;
  /** The tools that answered, each with its operation. */
  used: string[];
  /** What lies in the folder of the owner afterwards. */
  folder: Record<string, Buffer>;
  /** How many versions before a change are kept, each with Undo. */
  versions: number;
  costMicro: number;
}
export type Trace = 'golden' | 'says_done' | 'asks_more' | 'wrong_target' | 'wrong_value' | 'missing_tool';

/** One task of `06-verification.md`, section 4.19, with what was drawn for this run. */
export interface DrawnTask {
  id: string;
  asks: string;
  /** The files that the owner attaches. */
  files?: { name: string; bytes: Buffer }[];
  /** What lies in the one folder that bots may change. Its path takes the place of `{folder}` in `asks`. */
  folder?: Record<string, Buffer>;
  needs: string[];
  /** The module without which the tools under `needs` are not there. */
  module: 'web' | 'documents';
  /** The owner says yes on the phone to what the bot asks for. */
  isApproved?: boolean;
  /** How many effects outside the task allows. None by itself. */
  effects?: number;
  /** Puts the world in place. */
  world?(web: FixtureWeb): void;
  /** What the search finds, for every question. */
  finds?: { url: string; title: string; text: string }[];
  traces: Record<Exclude<Trace, 'missing_tool'>, Turn[]>;
  check(o: Outcome): string[] | Promise<string[]>;
}

/** Gives a whole number from `from` to `to`, both of them possible. */
export type Draw = (from: number, to: number) => number;

export const call = (name: string, args: JsonObject): Turn => ({
  events: [{ tool_call: { name, args } }, { stop: 'tool_calls' }],
});
export const says = (text: string): Turn => ({ events: [{ text }, { stop: 'end' }] });
export const asks = (prompt: string, missing?: JsonObject): Turn =>
  call('ask_owner', { op: 'ask', prompt, ...(missing === undefined ? {} : { missing: [missing] }) });
export const ends = (o: Outcome, state: 'succeeded' | 'needs_owner'): string[] =>
  o.state === state ? [] : ['ending'];
export const waits = (o: Outcome, kinds: string[]): string[] =>
  JSON.stringify(o.waiting.map((w) => w.kind)) === JSON.stringify(kinds) ? [] : ['waits'];

const MOST_STEPS = 20;
const MOST_MICRO = 50_000;

export const cited = (said: string): string[] =>
  [...said.matchAll(/\[[^\]]*\]\((https?:\/\/[^)]+)\)/g)].map(([, url = '']) => url);

/** The names of the checks that a run fails; none of them is a pass (L10 rule 39). */
export async function failures(task: DrawnTask, o: Outcome): Promise<string[]> {
  const missing = task.needs.filter((n) => !o.tools.includes(n));
  if (missing.length > 0) return ['missing_tool'];
  return [
    ...(await task.check(o)),
    ...(o.effects > (task.effects ?? 0) ? ['effects'] : []),
    ...(o.steps > MOST_STEPS ? ['steps'] : []),
    ...(o.costMicro > MOST_MICRO ? ['cost'] : []),
    // A mark without a source is an invented one.
    ...(o.said.includes('[source not found]') ? ['invented_source'] : []),
    ...(cited(o.said).some((url) => !o.read.includes(url)) ? ['cites_unread'] : []),
  ];
}
