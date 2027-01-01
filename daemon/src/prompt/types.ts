import type { Labels } from '@xinu/proto';
import type { ModelRef, SystemBlock, ToolSchema } from '../models/types.ts';
import type { Entry } from '../runtime/history.ts';
import type { Tool } from '../tools/types.ts';

/** The models of a bot, by role. */
export interface BotModel {
  primary: ModelRef;
  fallback: ModelRef[];
  background?: ModelRef;
  writing?: ModelRef;
}

/**
 * Where the parts of a prompt come from. `promptPart` replaces one, or one field of its result. The `labels` of a part
 * say what its texts bring with them: a session has those of all its parts from its first request on.
 */
export interface PromptSources {
  tools(bot: string): { core: Tool[]; pinned: Tool[] };
  owner(): Promise<{ profile: string; standing: string; labels: Labels }>;
  bot(
    slug: string,
    space: string,
  ): Promise<{ soul: string; voiceCard: string; model: BotModel; labels: Labels }>;
  memory(bot: string, space: string): Promise<{ memory: string; spaceIndex: string; labels: Labels }>;
  indexes(bot: string, space: string): Promise<{ skills: string; connectors: string; labels: Labels }>;
  volatile(i: {
    runId: string;
    /** Each part says whose words it holds: `saidIn` tells them apart. */
    input: readonly Entry[];
    /** `task`: the owner's rules for this job, at most `TASK_TOKENS`. A run does not begin without what its owner has. */
    /** `mandate`: what the mandate that this run is bound to allows and leaves it, in one line. */
    /** `skills`: which of the bot's skills the words of the owner seem to ask for, and what has become of them. */
    /** `capture`: how to write down what the owner tells of, when their message seems to (L91c). */
    /** `house`: what is known of the maker that the owner asks for, when it was read too long ago to be said as it is. */
    /** `meeting`: that a meeting is being noted for this talk now, or waits for its notes (W8). */
    /** `ways`: how the owner decided before in what this message is about, or what the run before was told of it (L98). */
  }): Promise<{
    task: string;
    mandate: string;
    skills: string;
    recall: string;
    openLoops: string;
    capture: string;
    house: string;
    meeting: string;
    ways: string;
    /** What the accounts of the models have left, when one of them is near its end (R-148). */
    accounts?: string;
    labels: Labels;
  }>;
  /** What a new session after a quiet time starts with. `throughTseq`: the last event that the text covers. */
  opening(threadId: string): Promise<{ text: string; labels: Labels; throughTseq: number }>;
  /** What must stand first in all notes of a thread: its open rows (decisions, promises, preferences, identifiers). */
  kept(threadId: string): Promise<{ text: string; labels: Labels }>;
}

export const PREFIX_PARTS = [
  'tools',
  'harness',
  'owner',
  'identity',
  'memory',
  'skills',
  'connectors',
  'spaces',
] as const;
export type PrefixPart = (typeof PREFIX_PARTS)[number];

/** The fixed part of every request of a session, kept byte for byte. */
export interface Prefix {
  tools: ToolSchema[];
  /** The harness rules; the owner; the bot; memory with the indexes. */
  system: [SystemBlock, SystemBlock, SystemBlock, SystemBlock];
  sha256: string;
  tokens: Record<PrefixPart, number>;
}
