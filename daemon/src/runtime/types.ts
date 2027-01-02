import type { ErrorBody, ModelEffort, Needs } from '@xinu/proto';
import type { RunContext } from '../engine/types.ts';
import type { ModelRef, Skipped, TokenUsage } from '../models/types.ts';
import type { Prefix } from '../prompt/types.ts';
import type { Tx } from '../store/index.ts';
import type { ToolExecutor } from '../tools/types.ts';
import type { Entry, Part } from './history.ts';

export interface SessionSpec {
  effort?: ModelEffort;
  threadId: string;
  /** `sessions.id`. */
  sessionId: string;
  bot: string;
  space: string;
  prefix: Prefix;
  /** Each part says what it is and which labels it has; a runtime sends nothing that has none. */
  history: Entry[];
  chain: ModelRef[];
  /** Asked first when the request shows a picture. */
  vision?: ModelRef[];
  /** The owner named the one of the chain for this answer: nobody else is asked for it, for a picture neither (R-736). */
  isAlone?: true;
  /** It goes on with a message that has a choice of its own, so whoever worked before in this run is not asked first. */
  isNext?: true;
  tools: ToolExecutor;
}
export interface SessionHandle {
  sessionId: string;
  resumed: boolean;
}

export interface TurnInput {
  runId: string;
  /** Stand before the input, in the same message. None when the run goes on and the conversation still holds them. */
  volatile: readonly Part[];
  input: Entry[];
  attended: boolean;
  /** The engine's hold on this run: its steps, its budget and its signal. */
  run: RunContext;
  /** Gives by `steer` what has come by now. Call it before a request is measured, so that nothing joins it unmeasured. */
  look(): void;
  /**
   * Marks as read what `input` and `steer` have brought. Call it inside the transaction that keeps them, so that a
   * crash neither loses a message of the owner nor shows it twice. More that came meanwhile arrives by `steer` first.
   */
  take(t: Tx): void;
  /**
   * Why this model may not do this part of the work of a bot that is kept to one agent, asked right before anything leaves
   * (R-736). Null: nothing is in the way. A runtime that asks through the client has the same from its parts.
   */
  astray?: (ref: ModelRef) => string | null;
}

/** Who gave an answer. `passed`: those before it that did not, and why. */
export interface WhoAnswered {
  ref: ModelRef;
  passed: Skipped[];
}
export type RuntimeEvent =
  /**
   * The next piece of the text block at this index of the present answer. `done` closes the block. `held`: nobody knows yet
   * whether the answer counts, so nothing of the block is stored before `answer`.
   */
  | { type: 'text'; index: number; text: string; done: boolean; held?: true }
  /** The present answer broke off or was turned down; what came of its text does not count and goes from every device. */
  | { type: 'restart' }
  /** The present answer is complete and kept. The next text belongs to another one. A runtime that knows says who gave it. */
  | ({ type: 'answer' } & Partial<WhoAnswered>)
  /**
   * Who has made the step that was just kept. `seen`: the request showed a picture. `background`: it was no step, but
   * the work beside the conversation that made room for the next one.
   */
  | ({ type: 'answered'; seen: boolean; background?: true } & WhoAnswered)
  | { type: 'tool'; callId: string; name: string; phase: 'started' | 'finished'; summary: string }
  | { type: 'usage'; ref: ModelRef; usage: TokenUsage; costMicro: number }
  /** `ref` becomes `runs.wait_ref`: the card, the draft or the account that it waits for, else the step. */
  | { type: 'waiting'; needs: Needs; stepId: string; ref: string; expiresAt: number }
  /** The last event of a turn, also after `waiting`. */
  | { type: 'done'; reason: 'end' | 'interrupted' | 'error'; error?: ErrorBody };

/**
 * One instance for each session. `send` yields the events of one turn and ends with `done`, except that a `waiting`
 * ends it too. `interrupt` makes a turn under way end with `interrupted`. It throws only `LegEnded`, which it passes on.
 */
export interface AgentRuntime {
  start(spec: SessionSpec): Promise<SessionHandle>;
  send(input: TurnInput): AsyncIterable<RuntimeEvent>;
  /** What the owner sent while a turn is under way. The next request of the turn carries it. */
  steer(parts: Part[]): void;
  interrupt(): void;
  stop(): Promise<void>;
}
