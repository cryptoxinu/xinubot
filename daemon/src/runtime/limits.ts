import type { ModelInfo } from '../models/types.ts';
import { PREFIX_CAP } from '../prompt/assemble.ts';

/** `attended`: the owner waits for the answer. */
export type RunKind = 'attended' | 'unattended';

/** All in tokens. */
export interface ContextLimits {
  /** The most that one answer may take. */
  output: number;
  /** A compaction comes before the first request of a run that would be larger, without its volatile text. */
  betweenTurns: number;
  /** The same between the steps of a run. */
  withinRun: number;
  /** No request is larger: the window without the room for the answer. */
  request: number;
  /** What a compaction leaves: the log, the owner's words beside it, and the end of the conversation as it was. */
  log: number;
  owner: number;
  recent: number;
}

const OUTPUT: Readonly<Record<RunKind, number>> = { attended: 8_000, unattended: 2_000 };
const BETWEEN_TURNS = 40_000;
const WITHIN_RUN = 90_000;
const LOG = 6_000;
const OWNER = 4_000;
/** No session keeps more of the owner's own words beside its notes. */
export const MOST_OWNER_WORDS = OWNER;
const RECENT = 8_000;
/** Of the window. */
const FULL = 0.7;
/** Of what the prefix leaves below the threshold, so that a small window is not full again at once. */
const KEPT = 0.6;

/**
 * The one place that decides when a context is compacted and how far (rules 28 to 30). `prefix`: what the fixed part of this
 * session takes, which long texts of the owner make larger than the usual one.
 */
export function contextLimits(
  model: Pick<ModelInfo, 'contextTokens' | 'maxOutputTokens'>,
  kind: RunKind,
  prefix = PREFIX_CAP,
): ContextLimits {
  const full = Math.floor(model.contextTokens * FULL);
  const betweenTurns = Math.min(BETWEEN_TURNS, full);
  const output = Math.min(OUTPUT[kind], model.maxOutputTokens, model.contextTokens - full);
  const room = Math.max(0, betweenTurns - Math.max(PREFIX_CAP, prefix)) * KEPT;
  const share = Math.min(1, room / (LOG + OWNER + RECENT));
  return {
    ...{ output, betweenTurns, withinRun: Math.min(WITHIN_RUN, full) },
    request: model.contextTokens - output,
    ...{ log: Math.floor(LOG * share), owner: Math.floor(OWNER * share) },
    recent: Math.floor(RECENT * share),
  };
}
