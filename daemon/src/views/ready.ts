import type { Json, JsonObject, Labels, View } from '@xinu/proto';
import type { Reader } from '../engine/rows.ts';
import { Registry } from '../registry.ts';
import type { EventRow, Tx } from '../store/index.ts';
import { type State, textOf } from './rows.ts';

/**
 * Views that a part of the daemon composes itself, such as the one of the owner's money. A bot asks for one by its name,
 * `{"ready": "money"}`, and types nothing of it. When somebody looks at it, it is composed again: a list that had no rows
 * when it was made is there as soon as it has some (R-620).
 */
export interface Reads {
  bot: string;
  space: string;
}
/** What a view was asked with, or the one that stands: a part with more than one view finds in it which one this is. */
export interface Which extends Reads {
  /** The talk in which it stands. Whoever reads there sees all that it shows. */
  threadId: string;
  asked?: JsonObject;
  whole?: View;
}
export interface Composed {
  /** As a bot might send it. */
  view: JsonObject;
  /** Words for the bot when there is nothing to show yet. */
  none?: string;
  /** Of what it read itself. Sources of the view bring their own labels. */
  labels?: Labels;
  /** Of when its data are, where that is earlier than now. */
  asOf?: number;
  /** The steps that a tap on it may start (L41). Without them no action with a step is shown. */
  steps?: readonly string[];
  /** Files that it shows and that its part holds. */
  pictures?: readonly string[];
}
/** A tap on an action with a step, with what stands in the controls. */
export interface StepTap {
  view: { id: string; rev: number; bot: string; space: string; threadId: string; whole: View };
  action: string;
  row?: string;
  values: State;
  /** Of the version that declared the step, as the app saw it. */
  digest?: string;
  clientOpId: string;
}
export interface ReadyView {
  make(r: Reader, at: Which): Composed;
  /** Whether this event is about what it shows, also where it has shown nothing of it so far. */
  touches(e: Pick<EventRow, 'type' | 'payload'>, at: Reads): boolean;
  /** Starts the step behind a tap, and says how that was taken. */
  tap?(t: Tx, tap: StepTap): string;
}

export const readyViews = new Registry<string, ReadyView>('ready view');
export const registerReadyView = (name: string, view: ReadyView): void => readyViews.add(name, view);

/** The ready view that is asked for, or none. */
export function askedReady(given: unknown): { name: string; ready: ReadyView } | undefined {
  const name =
    typeof given === 'object' && given !== null && 'ready' in given ? textOf(given.ready as Json) : '';
  const ready = readyViews.get(name);
  return ready === undefined ? undefined : { name, ready };
}
