import type { RunContext } from '../engine/types.ts';
import type { Tx } from '../store/index.ts';
import type { JsonBlob } from '../tools/stored.ts';
import type { LabelStore } from '../tools/types.ts';
import type { DeclinedBy, StoredStep, Verdict } from './context.ts';
import { mayDecline } from './refusal-signs.ts';
import type { RuntimeEvent } from './types.ts';
import type { Labels } from '@xinu/proto';

/** What the owner reads in the place of an answer that the provider ended as refused. */
export const REFUSED = 'The model declined to answer this.';

type Told = Extract<RuntimeEvent, { type: 'text' }>;
/** More than this is seldom a refusal, and an answer that is long has to be read while it comes. */
const BRIEF = 600;
/**
 * What the owner sees of an answer that may still turn out as a refusal. Pieces pass at once, but for as long as the
 * answer is short and its words may be one; and no block is told of as finished before the whole of it counts.
 */
export class Curtain {
  readonly #texts = new Map<number, string>();
  #held: Told[] = [];

  pass(e: Told): Told[] {
    this.#texts.set(e.index, (this.#texts.get(e.index) ?? '') + e.text);
    this.#held.push(e.done ? { ...e, held: true } : e);
    return this.isDown() ? [] : this.lift();
  }
  isDown(): boolean {
    const text = [...this.#texts.values()].join('\n');
    return text.length <= BRIEF && mayDecline(text);
  }
  /** What it kept back. */
  lift(): Told[] {
    return this.#held.splice(0);
  }
}

/**
 * An answer that may turn the order down. The step reads as unanswered until one of the two is called, so that after a
 * crash between them the step is made again, and nobody reads a refusal that was never judged.
 */
export interface Held {
  by: DeclinedBy;
  stepId: string;
  /** What of it was not shown yet. */
  shows: RuntimeEvent[];
  /** It counts as it is. `also` runs in the same transaction, here and below. */
  keep(also?: (t: Tx) => void): void;
  /** Its words are dropped. */
  drop(verdict: Verdict | null, also: (t: Tx) => void): void;
  /** The same after `keep`, in a transaction of the caller. False: the step is not as it was left. */
  takeBack(t: Tx, verdict: Verdict): boolean;
}

/** The slice of `Contexts` that writes a step. */
export interface HeldSteps {
  blob(step: StoredStep, labels: Labels, thread: string): JsonBlob;
  swap(t: Tx, stepId: string, to: JsonBlob): void;
  takeBack(
    t: Tx,
    at: { stepId: string; blob: string; step: StoredStep; thread: string },
    declined: NonNullable<StoredStep['declined']>,
    labels: Labels,
  ): boolean;
}

/** Holds a step that is stored as unanswered in `blob`. `whole` is what makes it an answered one. */
export function heldStep(
  p: { contexts: HeldSteps; labels: Pick<LabelStore, 'read'> },
  ctx: RunContext,
  o: Pick<Held, 'by' | 'stepId' | 'shows'> & { blob: string; step: StoredStep; whole: Partial<StoredStep> },
): Held {
  const { by, stepId, shows, step, whole } = o;
  let { blob } = o;
  const thread = ctx.run.threadId;
  const labels = (): Labels => p.labels.read(thread).labels;
  const swap = (more: Partial<StoredStep>, also?: (t: Tx) => void): void => {
    const next = p.contexts.blob({ ...step, ...more }, labels(), thread);
    ctx.commit((t) => {
      p.contexts.swap(t, stepId, next);
      also?.(t);
    });
    blob = next.sha256;
  };
  return {
    ...{ by, stepId, shows },
    keep: (also) => swap(whole, also),
    drop: (verdict, also) => swap({ declined: { by, verdict } }, also),
    takeBack: (t, verdict) =>
      p.contexts.takeBack(t, { stepId, blob, step, thread }, { by, verdict }, labels()),
  };
}
