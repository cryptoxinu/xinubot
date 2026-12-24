import type { Json, JsonObject } from '../../../proto/gen/ts/index.ts';
import type { FixtureWeb } from '../../../daemon/test/support/fixture-web.ts';
import type { Turn } from '../../../daemon/test/support/scripted-provider/script.ts';

/** What became of a run, read from the store and from the fakes, never from what the bot says of itself. */
export interface Outcome {
  state: string;
  /** The tools that the model was offered. */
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
  costMicro: number;
  /** Kinds of the cards by which the owner was asked to do something by hand, answered or not. */
  handed: string[];
  /** The files of the workspace, each with the digest of what is in it. */
  files: Record<string, string>;
}
export type Trace = 'golden' | 'says_done' | 'asks_more' | 'wrong_target' | 'wrong_value' | 'missing_tool';

type Wrong = Exclude<Trace, 'golden' | 'missing_tool'>;
export type Traces = Record<'golden' | Wrong, Turn[]>;
/** What a task in a real browser needs beside its sites. */
export interface InChrome {
  /** Settings that the owner has signed. */
  settings?: Record<string, Json>;
  /** Sites where the owner is signed in. */
  accounts?: { id: string; label: string; origin: string }[];
  /** What the owner does by hand when the run waits for that. `pass`: the page is looked at again, by the owner. */
  owner?(d: { pass(): Promise<void> }): Promise<void>;
}

/** One task of `06-verification.md`, section 4.19, with what was drawn for this run. */
export interface DrawnTask {
  id: string;
  asks: string;
  /** A text file that the owner attaches. */
  file?: { name: string; text: string };
  needs: string[];
  /** Puts the world in place. */
  world(web: FixtureWeb): void;
  /** What the search finds, for every question. */
  finds: { url: string; title: string; text: string }[];
  /** `seen`: what the model was shown last, for a turn that hangs on it. */
  traces: Traces | ((seen: () => string) => Traces);
  chrome?: InChrome;
  check(o: Outcome): string[];
}

const MOST_STEPS = 20;
const MOST_MICRO = 50_000;

export const cited = (said: string): string[] =>
  [...said.matchAll(/\[[^\]]*\]\((https?:\/\/[^)]+)\)/g)].map(([, url = '']) => url);

/** The names of the checks that a run fails; none of them is a pass (L10 rule 39). */
export function failures(task: DrawnTask, o: Outcome): string[] {
  const missing = task.needs.filter((n) => !o.tools.includes(n));
  if (missing.length > 0) return ['missing_tool'];
  return [
    ...task.check(o),
    ...(o.effects > 0 ? ['effects'] : []),
    ...(o.steps > MOST_STEPS ? ['steps'] : []),
    ...(o.costMicro > MOST_MICRO ? ['cost'] : []),
    // A mark without a source is an invented one.
    ...(o.said.includes('[source not found]') ? ['invented_source'] : []),
    ...(cited(o.said).some((url) => !o.read.includes(url)) ? ['cites_unread'] : []),
  ];
}
